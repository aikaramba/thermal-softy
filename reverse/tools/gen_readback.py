#!/usr/bin/env python3
"""Generate app/src/shared/readback.generated.ts: how camera query replies map to
UI state, translated from the original app.

The original works in three hops, all reproduced here:
  1. HomeViewModel.Handel*Page(data): reply bytes -> NotifyCenter.Send("UpdateX", expr(data))
  2. <View>Model: NotifyCenter.Recv("UpdateX", value => m_field = expr(value))
  3. property getters: Prop => m_field  /  Prop => m_field == N

C# expressions are translated to TypeScript only when every token is understood;
everything else is skipped and listed in the report.
Usage: python3 reverse/tools/gen_readback.py
"""
import json
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parents[2]
VMS = ROOT / "reverse/decompiled/Module/Module.ViewModels"
OUT = ROOT / "app/src/shared/readback.generated.ts"
REPORT = ROOT / "reverse/readback-report.txt"

PAGE_HANDLERS = {
    "HandelStatusPage": 0x00, "HandelSetupPage": 0x01, "HandelVideoPage": 0x02,
    "HandelAppPage": 0x03, "HandelMeasurePage": 0x04, "HandelExpertPage": 0xA0,
}

skipped = []


def block_at(text, i):
    depth = 0
    for j in range(i, len(text)):
        if text[j] == "{":
            depth += 1
        elif text[j] == "}":
            depth -= 1
            if depth == 0:
                return text[i + 1:j], j + 1
    return text[i + 1:], len(text)


def method_body(src, name):
    m = re.search(r"\n\t(?:private|public|protected) [\w<>\[\]]+ " + name + r"\([^)]*\)\n\t\{", src)
    if not m:
        return ""
    body, _ = block_at(src, m.end() - 1)
    return body


# ---------------------------------------------------------------- C# -> TS expressions
CAST_DROP = r"\((?:byte|int|uint|long|ulong|double|float|ushort|decimal|object)\)"
ALLOWED = re.compile(r"^(?:\s|d\[\d+\]|v|s16|s8|s32|Math\.(?:round|abs|floor)|[0-9.]+|[-+*/%&|^~<>()?:!=]|<<|>>|true|false)*$")


def apply_cast(expr, cast, fn):
    """Turn `(short)X` into `fn(X)` where X is the next primary expression."""
    out = ""
    i = 0
    tok = f"({cast})"
    while True:
        j = expr.find(tok, i)
        if j < 0:
            return out + expr[i:]
        out += expr[i:j]
        k = j + len(tok)
        while k < len(expr) and expr[k] == " ":
            k += 1
        if k < len(expr) and expr[k] == "(":
            depth = 0
            for e in range(k, len(expr)):
                if expr[e] == "(":
                    depth += 1
                elif expr[e] == ")":
                    depth -= 1
                    if depth == 0:
                        break
            operand = expr[k:e + 1]
            i = e + 1
        else:
            m = re.match(r"[\w.\[\]]+", expr[k:])
            operand = m.group(0) if m else ""
            i = k + len(operand)
        out += f"{fn}({operand})"


def unwrap(e):
    prev = None
    while prev != e:
        prev = e
        e = re.sub(r"^(?:int|short|ushort|byte|double|float)\.Parse\((.*)\)$", r"\1", e.strip())
        e = re.sub(r"^\((.*)\)\.ToString\(\)$", r"(\1)", e.strip())
        e = re.sub(r"^([\w\[\]]+)\.ToString\(\)$", r"\1", e.strip())
    return e


def translate(expr, data_var="data", value_var="value", locals_=None):
    e = unwrap(expr)
    for name, sub in (locals_ or {}).items():
        e = re.sub(r"\b" + re.escape(name) + r"\b", f"({sub})", e)
    e = re.sub(r"Convert\.ToBoolean\((.*)\)$", r"(\1) != 0", e)
    e = re.sub(r"Convert\.To(?:Int32|Int16|Byte|Double|Single)\((.*)\)$", r"\1", e)
    e = e.replace("(bool)", "!!")
    e = apply_cast(e, "short", "s16")
    e = apply_cast(e, "sbyte", "s8")
    e = re.sub(CAST_DROP, "", e)
    e = re.sub(r"\b" + data_var + r"\[(\d+)\]", r"d[\1]", e)
    e = re.sub(r"\b" + value_var + r"\b", "v", e)
    e = re.sub(r"(\d+(?:\.\d+)?)[fFdD]\b", r"\1", e)
    e = e.replace("Math.Round", "Math.round").replace("Math.Abs", "Math.abs")
    if not ALLOWED.match(e):
        return None
    return e


# ---------------------------------------------------------------- 1. reply bytes -> events
def case_chunks(switch_inner):
    """Split a switch body into (labels, text) at top-level case labels."""
    chunks, depth, cur_labels, start, i = [], 0, [], 0, 0
    pending = []
    for m in re.finditer(r"case (\d+):|default:|\{|\}", switch_inner):
        t = m.group(0)
        if t == "{":
            depth += 1
        elif t == "}":
            depth -= 1
        elif depth == 0:
            if cur_labels and switch_inner[start:m.start()].strip():
                chunks.append((cur_labels, switch_inner[start:m.start()]))
                cur_labels = []
            if m.group(1):
                cur_labels.append(int(m.group(1)))
            start = m.end()
    if cur_labels:
        chunks.append((cur_labels, switch_inner[start:]))
    return chunks


LOCAL_ASSIGN = re.compile(r"(?:\b(?:int|byte|short|ushort|uint|double|float) )?\b(num\d*|tmp\d*|val\w*|value\d+|temp\w*|b\d*) = ([^;=][^;]*);")


def resolve_locals(raw, before):
    """Substitute local variables with their nearest preceding assignment (recursively)."""
    out = raw
    for _ in range(4):
        names = set(re.findall(r"\b(num\d*|tmp\d*|val\w*|value\d+|temp\w*|b\d*)\b", out))
        if not names:
            break
        for n in names:
            last = None
            for m in LOCAL_ASSIGN.finditer(before):
                if m.group(1) == n:
                    last = m.group(2)
            if last is None:
                return None
            out = re.sub(r"\b" + n + r"\b", f"({last})", out)
    return out


def sends_in(text, prefix):
    out = []
    for m in re.finditer(r'NotifyCenter\.Send\("(Update\w+)", ([^;]+)\);', text):
        ev, raw = m.group(1), m.group(2)
        resolved = resolve_locals(raw, prefix + text[:m.start()])
        if resolved is None or "data[" not in resolved:
            if "data[" in raw or resolved is None:
                skipped.append(f"send {ev}: {raw}")
            continue
        ts = translate(resolved)
        if ts is None:
            skipped.append(f"send {ev}: {raw}")
            continue
        out.append((ev, ts))
    return out


def page_events(src):
    result = {}  # (page, sub) -> [(event, tsexpr)]
    for name, page in PAGE_HANDLERS.items():
        body = method_body(src, name)
        sw = re.search(r"switch \(data\[4\]\)\s*\{", body)
        if sw:
            inner, _ = block_at(body, sw.end() - 1)
            pre = body[:sw.start()]
            for labels, text in case_chunks(inner):
                ev = sends_in(text, pre)
                for sub in labels:
                    result.setdefault((page, sub), []).extend(ev)
        else:
            # `if (data[4] == N) {...}` style
            for m in re.finditer(r"data\[4\] == (\d+)\)\s*\{", body):
                text, _ = block_at(body, m.end() - 1)
                result.setdefault((page, int(m.group(1))), []).extend(sends_in(text, body[:m.start()]))
            if page == 0x01 or not result.get((page, 0)):
                ev = sends_in(body, "")
                if ev and not any(k[0] == page for k in result):
                    result[(page, 0)] = ev
    # de-duplicate per page/sub keeping first translation of each event
    for k, v in result.items():
        seen, uniq = set(), []
        for ev, ts in v:
            if ev not in seen:
                seen.add(ev)
                uniq.append((ev, ts))
        result[k] = uniq
    return result


# ---------------------------------------------------------------- 2/3. events -> state, getters
def vm_props(src):
    getters, setters = {}, {}
    for m in re.finditer(r"\n\tpublic ([\w<>\[\], ]+) (\w+)\n\t\{(.*?)\n\t\}\n", src, re.S):
        typ, name, body = m.group(1), m.group(2), m.group(3)
        g = re.search(r"\n\t\tget\n\t\t\{(.*?)\n\t\t\}", body, re.S)
        if g:
            gb = g.group(1).strip()
            mm = re.fullmatch(r"return (m_\w+|_\w+);", gb)
            if mm:
                getters[name] = {"field": mm.group(1), "type": typ}
            mm = re.fullmatch(r"return (m_\w+|_\w+) == (\d+);", gb)
            if mm:
                getters[name] = {"field": mm.group(1), "eq": int(mm.group(2)), "type": typ}
    return getters


def receivers(src, getters):
    out = {}
    field_to_prop = {g["field"]: p for p, g in getters.items() if "eq" not in g}
    for m in re.finditer(r'NotifyCenter\.(?:Mul)?Recv\("(Update\w+)", delegate\(object (\w+)\)\s*\{', src):
        body, _ = block_at(src, m.end() - 1)
        ev, var = m.group(1), m.group(2)
        # only top-level simple assignments
        top = re.sub(r"\{[^{}]*\}", "", body)
        for a in re.finditer(r"^\s*(m_\w+|_\w+|[A-Z]\w+) = ([^;]+);", top, re.M):
            target, raw = a.group(1), a.group(2)
            key = field_to_prop.get(target, target) if target.startswith(("m_", "_")) else target
            ts = translate(raw, value_var=var)
            if ts is None:
                skipped.append(f"recv {ev} -> {target}: {raw}")
                continue
            out.setdefault(ev, []).append({"key": key, "expr": ts})
    return out


def main():
    home = (VMS / "HomeViewModel.cs").read_text(encoding="utf-8")
    pages = page_events(home)
    getters, recv = {}, {}
    for f in sorted(VMS.glob("*.cs")):
        src = f.read_text(encoding="utf-8")
        g = vm_props(src)
        for k, v in g.items():
            getters.setdefault(k, v)
        for ev, lst in receivers(src, g).items():
            for r in lst:
                if r not in recv.setdefault(ev, []):
                    recv[ev].append(r)
    # derived getters keyed by the property owning the field
    field_to_prop = {g["field"]: p for p, g in getters.items() if "eq" not in g}
    derived = {p: {"key": field_to_prop.get(g["field"], g["field"]), "eq": g["eq"]} for p, g in getters.items() if "eq" in g}

    L = ["// AUTO-GENERATED by reverse/tools/gen_readback.py from the decompiled Guide app. Do not edit.",
         "/* eslint-disable */",
         "const s16 = (x: number): number => (x << 16) >> 16",
         "const s8 = (x: number): number => (x << 24) >> 24",
         "",
         "/** Pages the original app queries; reply bytes -> named update events. */",
         "export const PAGE_EVENTS: Record<string, (d: Uint8Array) => [string, number | boolean][]> = {"]
    for (page, sub), evs in sorted(pages.items()):
        if not evs:
            continue
        items = ", ".join(f"[{json.dumps(ev)}, {ts}]" for ev, ts in evs)
        L.append(f"  '{page:02x}.{sub:02x}': (d) => [{items}],")
    L += ["}", "", "/** Update events -> state keys (VM property names) with value transforms. */",
          "export const RECEIVERS: Record<string, [string, (v: number) => number | boolean][]> = {"]
    for ev in sorted(recv):
        items = ", ".join(f"[{json.dumps(r['key'])}, (v) => {r['expr']}]" for r in recv[ev])
        L.append(f"  {ev}: [{items}],")
    L += ["}", "", "/** Properties derived from another key: prop === (state[key] == eq). */",
          "export const DERIVED: Record<string, { key: string; eq: number }> = " + json.dumps(derived, indent=1) + "", ""]
    OUT.write_text("\n".join(L), encoding="utf-8")
    n_ev = sum(len(v) for v in pages.values())
    REPORT.write_text("Skipped (not translated automatically):\n" + "\n".join(skipped), encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)}: {len(pages)} page/sub replies, {n_ev} byte->event rules, "
          f"{sum(len(v) for v in recv.values())} event->state rules, {len(derived)} derived props; "
          f"{len(skipped)} skipped (see {REPORT.relative_to(ROOT)})")


if __name__ == "__main__":
    main()


# ---------------------------------------------------------------- protocol tables
def gen_protocol_tables():
    """Camera model tables and acknowledgement messages from ProtocolMap.cs."""
    src = (ROOT / "reverse/decompiled/CommandHelper/CommandHelper/ProtocolMap.cs").read_text(encoding="utf-8")

    def dict_block(name):
        i = src.index(f"{name} = new Dictionary")
        b = src.index("{", i)
        inner, _ = block_at(src, b)
        return inner

    def coin(name):
        return {int(k): [a, b] for k, a, b in re.findall(r'\{\s*(\d+),\s*new string\[2\]\s*\{\s*"([^"]*)",\s*"([^"]*)"\s*\}\s*\}', dict_block(name))}

    def resolution():
        return {int(k): [int(w), int(h)] for k, w, h in re.findall(r"\{\s*(\d+),\s*new int\[2\]\s*\{\s*(\d+),\s*(\d+)\s*\}\s*\}", dict_block("ResolutionMap"))}

    acks = {int(k): {"zh": zh, "en": en} for k, zh, en in re.findall(r'\{\s*(\d+),\s*new string\[2\]\s*\{\s*"([^"]*)",\s*"([^"]*)"\s*\}\s*\}', dict_block("HandshakeCmdMap"))}
    out = ROOT / "app/src/shared/protocol/tables.generated.ts"
    out.write_text(
        "// AUTO-GENERATED by reverse/tools/gen_readback.py from ProtocolMap.cs. Do not edit.\n"
        "/** Camera models by status-page index: [name, 'Thermometry' | 'View']. */\n"
        f"export const COIN_MAP: Record<number, [string, string]> = {json.dumps(coin('CoinMap'))}\n\n"
        "/** Same, for ASIC2-based models (status byte 6 == 4). */\n"
        f"export const COIN_MAP_ASIC2: Record<number, [string, string]> = {json.dumps(coin('CoinMap4Asic2'))}\n\n"
        "/** Sensor resolution by status page byte 13 (original ProtocolMap.ResolutionMap). */\n"
        f"export const RESOLUTION_MAP: Record<number, [number, number]> = {json.dumps(resolution())}\n\n"
        "/** Acknowledgement codes (byte 3 of `55 AA 01 <code> .. F0`) and their messages. */\n"
        f"export const ACK_MESSAGES: Record<number, string> = {json.dumps({k: v['en'] for k, v in acks.items()}, ensure_ascii=False, indent=1)}\n",
        encoding="utf-8",
    )
    print(f"wrote {out.relative_to(ROOT)}: {len(coin('CoinMap'))}+{len(coin('CoinMap4Asic2'))} models, {len(acks)} ack messages")


if __name__ == "__main__":
    gen_protocol_tables()
