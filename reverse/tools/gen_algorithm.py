#!/usr/bin/env python3
"""Generate app/src/shared/algorithm.generated.ts from the original "ASIC2.0 algorithm
debug" windows (AlgorithmASIC2 / UncooledAlgorithmASIC2).

Those windows are code-behind driven, so they get their own generator:
  * layout (tabs, sub-tabs, rows) from the decompiled XAML,
  * what each control does, classified from the actual handler body
    (checkbox / single field / group of fields / packed 32-bit / dropdown),
  * which query each tab sends (tabControl_SelectionChanged / window Loaded),
  * reply parsing from RefreshUi (reply bytes -> field values).
Anything that does not fit is reported, never guessed.

Usage: python3 reverse/tools/gen_algorithm.py
"""
import json
import pathlib
import re
import sys
import xml.etree.ElementTree as ET

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "reverse/tools"))
from gen_readback import translate  # noqa: E402

XAML = ROOT / "reverse/decompiled/xaml/Module/views"
VIEWS = ROOT / "reverse/decompiled/Module/Module.Views"
VMS = ROOT / "reverse/decompiled/Module/Module.ViewModels"
OUT = ROOT / "app/src/shared/algorithm.generated.ts"
KNOWN_CMDS = set(re.findall(r"^  (\w+): \{", (ROOT / "app/src/shared/protocol/commands.generated.ts").read_text(), re.M))
problems = []
NAME_TO_TAG = {}


def block_at(text, i):
    depth = 0
    for j in range(i, len(text)):
        if text[j] == "{":
            depth += 1
        elif text[j] == "}":
            depth -= 1
            if depth == 0:
                return text[i + 1:j], j + 1
    raise ValueError("unbalanced")


def methods(src):
    out = {}
    for m in re.finditer(r"\n\tprivate void (\w+)\([^)]*\)\n\t\{", src):
        out[m.group(1)] = block_at(src, m.end() - 1)[0]
    return out


def strip(tag):
    return tag.split("}", 1)[-1]


def attrs(el):
    return {strip(k): v for k, v in el.attrib.items()}


# ---------------------------------------------------------------- handler classification
def classify(name, body, vm_methods):
    b = re.sub(r"//[^\n]*", "", body)
    if not b.strip():
        return None
    if "foreach (object item in children)" in b:
        return {"kind": "sibling", "wide": "_32bit" in b}
    if "IsChecked" in b and "SendProtocol" in b:
        return {"kind": "checkbox"}
    if "SelectedIndex" in b and "Tag" in b:
        return {"kind": "combobox"}
    if "_32bit" in b:
        vars_ = dict(re.findall(r"(?:byte|ushort|int) (\w+) = (?:byte|ushort|int)\.Parse\((\w+)\.Text\);", b))
        pm = re.search(r"_32bit = \(uint\)\((.*?)\);", b, re.S)
        tm = re.search(r'SendProtocol", (?:\(\(FrameworkElement\)(\w+)\)\.Tag|"(\w+)")\)', b)
        if not (vars_ and pm and tm):
            problems.append(f"pack handler {name} not understood")
            return None
        expr = pm.group(1)
        for v, field in vars_.items():
            expr = re.sub(r"\b" + v + r"\b", f"v[{json.dumps(NAME_TO_TAG.get(field, field))}]", expr)
        return {"kind": "pack", "fields": list(vars_.values()), "expr": expr, "tagOf": tm.group(1), "tag": tm.group(2)}
    fields = re.findall(r"int\.Parse\((\w+)\.Text\)", b)
    if fields:
        return {"kind": "group", "fields": fields}
    return {"kind": "unknown"}


def vm_group(cmd, vm_src):
    """LWDRCommand -> LWDRExcute(): ordered fields sent with 200 ms gaps."""
    m = re.search(cmd + r" = new DelegateCommand\(\(Action<object>\)delegate\s*\{\s*(\w+)\(\);", vm_src)
    if not m:
        return None
    body = methods(vm_src).get(m.group(1), "")
    props = re.findall(r"int\.Parse\((\w+)\);\s*NotifyCenter\.Send\(\"SendProtocol\", \"(\w+)\"\)", body)
    return [tag for _, tag in props]


# ---------------------------------------------------------------- layout walk
def walk_rows(container, ctx):
    """Collect rows (Grid with a label + control [+ button]) in document order."""
    rows = []
    for el in container.iter():
        if strip(el.tag) != "Grid":
            continue
        kids = list(el)
        tags = [strip(k.tag) for k in kids]
        if not any(t in ("CheckBox", "TextBox", "ComboBox") for t in tags):
            continue
        label = next((attrs(k).get("Text") for k in kids if strip(k.tag) == "TextBlock" and attrs(k).get("Text")), None)
        ctrl = next(k for k in kids if strip(k.tag) in ("CheckBox", "TextBox", "ComboBox"))
        a = attrs(ctrl)
        tag = a.get("Tag") or a.get("Name")
        if not tag:
            continue
        row = {"label": (label or tag or "").strip(), "field": tag, "name": a.get("Name") or tag, "control": strip(ctrl.tag)}
        NAME_TO_TAG[row["name"]] = tag
        if strip(ctrl.tag) == "ComboBox":
            row["options"] = [attrs(o).get("Content", "") for o in ctrl if strip(o.tag) == "ComboBoxItem"]
        btns = [attrs(k) for k in kids if strip(k.tag) == "Button"]
        handler = a.get("Click") or a.get("SelectionChanged")
        if btns:
            handler = btns[0].get("Click") or ""
            cmd = re.match(r"\{Binding (\w+)\}", btns[0].get("Command", "") or "")
            row["button"] = {"click": handler, "command": cmd.group(1) if cmd else None}
        row["handler"] = handler
        rows.append(row)
    return rows


def build_screen(xaml_file, view_file, vm_file, value_param, tab_queries, single_query=None):
    root = ET.fromstring((XAML / xaml_file).read_text(encoding="utf-8"))
    view_src = (VIEWS / view_file).read_text(encoding="utf-8")
    vm_src = (VMS / vm_file).read_text(encoding="utf-8") if vm_file else ""
    hs = methods(view_src)
    top = next((e for e in root.iter() if strip(e.tag) == "TabControl"), None)
    tabs = []
    tab_items = [t for t in top if strip(t.tag) == "TabItem"] if top is not None else [root]
    for ti, tab in enumerate(tab_items):
        title = (attrs(tab).get("Header") or "Algorithm").strip()
        inner_tc = next((e for e in tab.iter() if strip(e.tag) == "TabControl"), None)
        subs = [s for s in inner_tc if strip(s.tag) == "TabItem"] if inner_tc is not None else [tab]
        sections = []
        for sub in subs:
            stitle = (attrs(sub).get("Header") or title).strip()
            rows_in = walk_rows(sub, None)
            rows = []
            for r in rows_in:
                h = classify(r["handler"], hs.get(r["handler"], ""), None) if r.get("handler") else None
                field = r["field"]
                item = {"label": r["label"], "field": field}
                if r["control"] == "CheckBox":
                    item["kind"] = "bool"
                elif r["control"] == "ComboBox":
                    item["kind"] = "enum"
                    item["options"] = r.get("options", [])
                else:
                    item["kind"] = "num"
                btn = r.get("button")
                if btn and btn.get("command"):
                    order = vm_group(btn["command"], vm_src)
                    if order:
                        item["group"] = order
                    else:
                        problems.append(f"{title}: VM command {btn['command']} not understood")
                elif h:
                    if h["kind"] == "sibling":
                        item["set"] = "self"
                    elif h["kind"] in ("checkbox", "combobox"):
                        item["set"] = "change"
                    elif h["kind"] == "group":
                        item["group"] = h["fields"]
                    elif h["kind"] == "pack":
                        tag = h["tag"] or h["tagOf"]
                        item["pack"] = {"fields": h["fields"], "expr": h["expr"], "command": tag}
                    else:
                        problems.append(f"{title}/{stitle}: handler {r['handler']} ({h['kind']})")
                rows.append(item)
            # Pack handlers the original never attached to a button (e.g. BACA ratios):
            # attach them to their first field so the values can actually be set.
            used = {r.get("button", {}).get("click") for r in rows_in}
            for hname, hbody in hs.items():
                if hname in used or "_32bit" not in hbody:
                    continue
                h = classify(hname, hbody, None)
                if not h or h["kind"] != "pack":
                    continue
                first = NAME_TO_TAG.get(h["fields"][0], h["fields"][0])
                for it in rows:
                    if it["field"] == first and "pack" not in it:
                        it["pack"] = {"fields": h["fields"], "expr": h["expr"], "command": h["tag"] or NAME_TO_TAG.get(h["tagOf"], h["tagOf"])}
                        it["restored"] = True
                        problems.append(f"note: {hname} was not reachable in the original UI; attached to {first}")
            members = {}
            for it in rows:
                if "pack" in it:
                    for f in it["pack"]["fields"]:
                        members[NAME_TO_TAG.get(f, f)] = it["pack"]["command"]
                    it["pack"]["fields"] = [NAME_TO_TAG.get(f, f) for f in it["pack"]["fields"]]
                if "group" in it:
                    it["group"] = [NAME_TO_TAG.get(f, f) for f in it["group"]]
            for it in rows:
                if it["field"] in members and "pack" not in it:
                    it["inPack"] = members[it["field"]]
                elif it["field"] not in KNOWN_CMDS and "pack" not in it:
                    problems.append(f"{title}/{stitle}: no command for field {it['field']}")
            if rows:
                sections.append({"title": stitle, "rows": rows})
        q = tab_queries.get(ti) if tab_queries else single_query
        tabs.append({"title": title, "query": q, "sections": sections})
    return {"valueParam": value_param, "tabs": tabs}


def tab_queries_from(view_src):
    body = methods(view_src).get("tabControl_SelectionChanged", "")
    return {int(i): c for i, c in re.findall(r"case (\d+):\s*NotifyCenter\.Send\(\"SendProtocol\", command_enum\.(\w+)\)", body)}


# ---------------------------------------------------------------- readback
def readback(view_src, default_key=None):
    body = methods(view_src).get("RefreshUi", "")
    body = re.sub(r"//[^\n]*", "", body)
    rules = {}
    key = default_key
    pending_bool = None
    for line in body.splitlines():
        s = line.strip()
        m = re.search(r"data\[3\] == (\d+) && data\[4\] == (\d+)", s)
        if m:
            key = f"{int(m.group(1)):02x}.{int(m.group(2)):02x}"
            continue
        m = re.match(r"if \(data\[(\d+)\] == (\d+)\)$", s)
        if m:
            pending_bool = (int(m.group(1)), int(m.group(2)))
            continue
        m = re.match(r"\(\(ToggleButton\)(\w+)\)\.IsChecked = (true|false);", s)
        if m and pending_bool and key:
            k, n = pending_bool
            # first branch (data[k] == n) sets the literal; we record the inverse for the else branch
            expr = f"d[{k}] {'==' if m.group(2) == 'true' else '!='} {n}"
            rules.setdefault(key, {}).setdefault(m.group(1), expr)
            continue
        m = re.match(r"(\w+)\.Text = (.+)\.ToString\(\);", s)
        if m and key:
            ts = translate(m.group(2))
            if ts is None:
                problems.append(f"readback {m.group(1)}: {m.group(2)}")
            else:
                rules.setdefault(key, {})[m.group(1)] = ts
            continue
        m = re.match(r"\(\(Selector\)(\w+)\)\.SelectedIndex = (.+);", s)
        if m and key:
            ts = translate(m.group(2))
            if ts is not None:
                rules.setdefault(key, {})[m.group(1)] = ts
    return rules


def export_layout(view_src):
    """RefreshUi's MapperDic.Add calls: reply key -> ordered [fileKey, field | null (blank line)]."""
    body = methods(view_src).get("RefreshUi", "")
    out, key = {}, None
    for line in body.splitlines():
        s = line.strip()
        m = re.search(r"data\[3\] == (\d+) && data\[4\] == (\d+)", s)
        if m:
            key = f"{int(m.group(1)):02x}.{int(m.group(2)):02x}"
            continue
        m = re.match(r'\w+MapperDic\.Add\("([^"]+)", (.+)\);$', s)
        if m and key:
            k, v = m.group(1), m.group(2)
            if v == '"WriteLine"':
                out.setdefault(key, []).append([k, None])
                continue
            f = re.search(r"\((?:ToggleButton|Selector)\)(\w+)\)|(\w+)\.Text", v)
            name = f.group(1) or f.group(2)
            out.setdefault(key, []).append([k, NAME_TO_TAG.get(name, name)])
    return out


def import_spec(view_src):
    ms = methods(view_src)
    tags = []
    for lst in re.findall(r"ImportTags\.AddRange\(new List<string>\s*\{(.*?)\}\);", ms.get("InitImportTags", ""), re.S):
        tags += re.findall(r'"(\w+)"', lst)
    body = ms.get("CommonImport", "")
    actions, packs = {}, {}
    for c in re.split(r"\n\t\tcase ", body)[1:]:
        name = re.match(r'"(\w+)":', c).group(1)
        b = c[c.index(":") + 1:]
        if b.strip().startswith("break"):
            actions[name] = "skip"
            continue
        sent = re.search(r'SendProtocol", "(\w+)"\)', b)
        if "_32bit" in b:
            vars_ = dict(re.findall(r'byte (\w+) = byte\.Parse\(ImportDics\["(\w+)"\]\.ToString\(\)\);', b))
            expr = re.search(r"_32bit = \(uint\)\((.*?)\);", b, re.S).group(1)
            for v, f in vars_.items():
                expr = re.sub(r"\b" + v + r"\b", f"v[{json.dumps(f)}]", expr)
            actions[name] = {"pack": sent.group(1) if sent else name}
            packs[name] = expr
        elif sent:
            actions[name] = {"send": sent.group(1)}
        else:
            problems.append(f"import case {name} not understood")
    return tags, actions, packs


def main():
    main_src = (VIEWS / "AlgorithmASIC2.cs").read_text(encoding="utf-8")
    unc_src = (VIEWS / "UncooledAlgorithmASIC2.cs").read_text(encoding="utf-8")
    screens = {
        "algorithm": build_screen("algorithmasic2.xaml", "AlgorithmASIC2.cs", "AlgorithmASIC2ViewModel.cs",
                                  "ASIC2Algorithm_Cur_Value", tab_queries_from(main_src)),
        "algorithm-uncooled": build_screen("uncooledalgorithmasic2.xaml", "UncooledAlgorithmASIC2.cs", None,
                                           "UncoolASIC2Algorithm_Cur_Value", None, single_query="uncoolAlogrithmASIC2"),
    }
    rb = readback(main_src)
    rb.update(readback(unc_src, default_key="02.0f"))

    rb = {k: {NAME_TO_TAG.get(f, f): e for f, e in v.items()} for k, v in rb.items()}
    # sanity: every readback field exists in the layout
    fields = {r["field"] for s in screens.values() for t in s["tabs"] for sec in t["sections"] for r in sec["rows"]}
    for k, v in rb.items():
        for f in v:
            if f not in fields:
                problems.append(f"readback field {f} ({k}) not in layout")

    L = ["// AUTO-GENERATED by reverse/tools/gen_algorithm.py from the original algorithm debug windows. Do not edit.",
         "/* eslint-disable */",
         "const s16 = (x: number): number => (x << 16) >> 16",
         "const s8 = (x: number): number => (x << 24) >> 24",
         "",
         "export interface AlgRow {",
         "  label: string",
         "  /** Field name = protocol command name (control Tag in the original). */",
         "  field: string",
         "  kind: 'bool' | 'num' | 'enum'",
         "  options?: string[]",
         "  /** 'change': sent when toggled/selected; 'self': own Set button. */",
         "  set?: 'change' | 'self'",
         "  /** Set button that sends these fields in order (200 ms apart). */",
         "  group?: string[]",
         "  /** Set button that packs several byte fields into one 32-bit value. */",
         "  pack?: { fields: string[]; command: string }",
         "  /** Member of a packed group; set by the row whose pack.command equals this. */",
         "  inPack?: string",
         "  /** The original never exposed a button for this pack (fixed here). */",
         "  restored?: boolean",
         "}",
         "export interface AlgTab { title: string; query: string | null; sections: { title: string; rows: AlgRow[] }[] }",
         "export interface AlgScreen { valueParam: string; tabs: AlgTab[] }",
         "",
         "export const ALGO_SCREENS: Record<string, AlgScreen> = " + json.dumps(
             {k: {**v, "tabs": [{**t, "sections": [{**s, "rows": [{kk: vv for kk, vv in r.items() if kk != "pack"} | ({"pack": {"fields": r["pack"]["fields"], "command": r["pack"]["command"]}} if "pack" in r else {}) for r in s["rows"]]} for s in t["sections"]]} for t in v["tabs"]]} for k, v in screens.items()},
             ensure_ascii=False, indent=1),
         "",
         "/** 32-bit packing for Mult buttons, keyed by the command they send. */",
         "export const ALGO_PACK: Record<string, (v: Record<string, number>) => number> = {"]
    for s in screens.values():
        for t in s["tabs"]:
            for sec in t["sections"]:
                for r in sec["rows"]:
                    if "pack" in r:
                        L.append(f"  {json.dumps(r['pack']['command'])}: (v) => ({r['pack']['expr']}) >>> 0,")
    exp = export_layout(main_src)
    tags, actions, ipacks = import_spec(main_src)
    # Fix over the original: CommonImport sends a few names that are not commands
    # (e.g. "bLbtEn" instead of LBT_EN), so those values were silently never imported.
    # The export layout maps the same file key to the real field.
    by_suffix = {fk.split(".")[-1]: f for entries in exp.values() for fk, f in entries if f}
    for tag, act in list(actions.items()):
        if isinstance(act, dict):
            k = "send" if "send" in act else "pack"
            if act[k] not in KNOWN_CMDS:
                real = by_suffix.get(act[k]) or by_suffix.get(tag)
                if real in KNOWN_CMDS:
                    problems.append(f"fixed import: {act[k]} -> {real}")
                    act[k] = real
                else:
                    problems.append(f"import: no command for {act[k]}")
    L += ["}", "",
          "/** Parameter file export (original SaveAsicParamToFile): query order and, per reply, [file key, field | null = blank line]. */",
          "export const ALGO_EXPORT_QUERIES = " + json.dumps(["LWDR", "NR3DY", "NR3DRAW", "DRC", "EE", "FPNC", "RFC", "DNS", "BACA", "LBT"]),
          "export const ALGO_EXPORT_LAYOUT: Record<string, [string, string | null][]> = " + json.dumps(exp, indent=1),
          "",
          "/** Parameter file import (original importParam_Click): values are read by position against these tags. */",
          "export const ALGO_IMPORT_TAGS: string[] = " + json.dumps(tags),
          "export const ALGO_IMPORT_ACTIONS: Record<string, 'skip' | { send: string } | { pack: string }> = " + json.dumps(actions, indent=1),
          "export const ALGO_IMPORT_PACK: Record<string, (v: Record<string, number>) => number> = {"]
    L += [f"  {json.dumps(k)}: (v) => ({e}) >>> 0," for k, e in ipacks.items()]
    L += ["}", "", "/** Reply (page.sub) -> field values, from the original RefreshUi. */",
          "export const ALGO_READBACK: Record<string, (d: Uint8Array) => Record<string, number | boolean>> = {"]
    for k, v in sorted(rb.items()):
        L.append(f"  '{k}': (d) => ({{ " + ", ".join(f"{json.dumps(f)}: {e}" for f, e in v.items()) + " }),")
    L += ["}", ""]
    OUT.write_text("\n".join(L), encoding="utf-8")
    n_rows = sum(len(sec["rows"]) for s in screens.values() for t in s["tabs"] for sec in t["sections"])
    print(f"wrote {OUT.relative_to(ROOT)}: {sum(len(s['tabs']) for s in screens.values())} tabs, {n_rows} fields, "
          f"{sum(len(v) for v in rb.values())} readback rules over {len(rb)} replies")
    if problems:
        print("problems:\n  " + "\n  ".join(dict.fromkeys(problems)))


if __name__ == "__main__":
    main()
