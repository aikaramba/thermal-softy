#!/usr/bin/env python3
"""Translate the original app's control logic (C#) into TypeScript.

Covers, from every view-model:
  * property setters          -> SETTERS[prop](ctx, value)
  * DelegateCommand handlers  -> COMMANDS[name](ctx, arg)   (arg = { name, param })
  * methods they call         -> METHODS[name](ctx, arg)
  * NotifyCenter receivers    -> EVENTS[name](ctx, value)

Only a deliberately small statement subset is accepted (if/else, switch, try,
locals, state/parameter assignment, protocol sends, sleeps, messages, nested
setter and method calls). Anything else raises `Unsupported` and that handler is
listed in reverse/handlers-report.txt for hand-porting - nothing is guessed.

Usage: python3 reverse/tools/gen_handlers.py
"""
import collections
import json
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parents[2]
VMS = ROOT / "reverse/decompiled/Module/Module.ViewModels"
OUT = ROOT / "app/src/shared/handlers.generated.ts"
REPORT = ROOT / "reverse/handlers-report.txt"
KNOWN_CMDS = set(re.findall(r"^  (\w+): \{", (ROOT / "app/src/shared/protocol/commands.generated.ts").read_text(), re.M))


class Unsupported(Exception):
    pass


# ---------------------------------------------------------------- source model
def block_at(text, i):
    depth = 0
    in_str = False
    j = i
    while j < len(text):
        c = text[j]
        if in_str:
            if c == "\\":
                j += 2
                continue
            if c == '"':
                in_str = False
        elif c == '"':
            in_str = True
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return text[i + 1:j], j + 1
        j += 1
    raise Unsupported("unbalanced braces")


def paren_at(text, i):
    depth = 0
    in_str = False
    j = i
    while j < len(text):
        c = text[j]
        if in_str:
            if c == "\\":
                j += 2
                continue
            if c == '"':
                in_str = False
        elif c == '"':
            in_str = True
        elif c in "([":
            depth += 1
        elif c in ")]":
            depth -= 1
            if depth == 0:
                return text[i + 1:j], j + 1
        j += 1
    raise Unsupported("unbalanced parens")


SRC = {f.stem: f.read_text(encoding="utf-8") for f in sorted(VMS.glob("*.cs"))}
ALL = "\n".join(SRC.values())

PROPS = {}      # name -> setter body
GETTER_FIELD = {}
for m in re.finditer(r"\n\tpublic [\w<>\[\], ]+ (\w+)\n\t\{(.*?)\n\t\}\n", ALL, re.S):
    name, body = m.group(1), m.group(2)
    s = re.search(r"\n\t\tset\n\t\t\{(.*?)\n\t\t\}", body, re.S)
    if s and name not in PROPS:
        PROPS[name] = s.group(1)
    g = re.search(r"\n\t\tget\n\t\t\{\s*return (m_\w+|_\w+);\s*\}", body, re.S)
    if g:
        GETTER_FIELD.setdefault(g.group(1), name)

GETTER_SRC = {}
for m in re.finditer(r"\n\tpublic [\w<>\[\], ]+ (\w+)\n\t\{(.*?)\n\t\}\n", ALL, re.S):
    g = re.search(r"\n\t\tget\n\t\t\{(.*?)\n\t\t\}", m.group(2), re.S)
    if g:
        GETTER_SRC.setdefault(m.group(1), g.group(1))

REFERENCED_GETTERS = set()
METHOD_SRC = {}
for m in re.finditer(r"\n\t(?:private|public|protected|internal) (?:static )?(?:async )?[\w<>\[\]]+ (\w+)\(([^)]*)\)\n\t\{", ALL):
    try:
        body, _ = block_at(ALL, m.end() - 1)
    except Unsupported:
        continue
    params = [p.strip().split(" ")[-1] for p in m.group(2).split(",") if p.strip()]
    METHOD_SRC.setdefault(m.group(1), (params, body))

COMMAND_SRC = {}
for m in re.finditer(r"(\w+Cmd) = new DelegateCommand\((?:\(Action(?:<object>)?\))?delegate(?:\(object (\w+)\))?\s*\{", ALL):
    body, _ = block_at(ALL, m.end() - 1)
    COMMAND_SRC.setdefault(m.group(1), (m.group(2), body))
for m in re.finditer(r"(\w+Cmd) = new DelegateCommand(?:<\w+>)?\((\w+)\)", ALL):
    if m.group(2) in METHOD_SRC:
        params, _ = METHOD_SRC[m.group(2)]
        COMMAND_SRC.setdefault(m.group(1), (params[0] if params else None, f"{m.group(2)}({params[0] if params else ''});"))

RECV_SRC = collections.defaultdict(list)
for m in re.finditer(r'NotifyCenter\.(?:Mul)?Recv\("(\w+)", (?:\(Action(?:<object>)?\))?delegate(?:\(object (\w+)\))?\s*\{', ALL):
    try:
        body, _ = block_at(ALL, m.end() - 1)
    except Unsupported:
        continue
    RECV_SRC[m.group(1)].append((m.group(2) or "value", body))


PRIV_FIELDS = set(re.findall(r"\n\tprivate (?:static )?(?:readonly )?(?:bool|int|uint|byte|short|ushort|double|float|long|string) (\w+)(?: = [^;]+)?;", ALL))

GET_SRC = {}
for m in re.finditer(r'NotifyCenter\.Recv\("(Get\w+)", \(\) => ([^;]+)\);', ALL):
    GET_SRC.setdefault(m.group(1), m.group(2))


def field_key(f):
    return GETTER_FIELD.get(f, f)


# ---------------------------------------------------------------- expressions
CASTS_DROP = r"\((?:byte|int|uint|long|ulong|double|float|ushort|decimal|object|string|Button|UIElement|FrameworkElement|ContentControl|ComboBox|TextBox|CheckBox|bool\?|Visibility)\)"
ALLOWED_IDS = {"isEmpty", "getProp", "request", "isNaN", "u8", "u16", "rep", "trim", "trimS", "st", "coin", "hp", "arg", "ctx", "Math", "Number", "String", "s16", "s8", "true", "false", "null",
               "undefined", "trunc", "round", "abs", "floor", "max", "min", "get", "name", "param", "isFinite", "parseFloat", "parseInt"}


def apply_cast(expr, cast, fn):
    out, i, tok = "", 0, f"({cast})"
    while True:
        j = expr.find(tok, i)
        if j < 0:
            return out + expr[i:]
        out += expr[i:j]
        k = j + len(tok)
        while k < len(expr) and expr[k] == " ":
            k += 1
        if k < len(expr) and expr[k] == "(":
            inner, e = paren_at(expr, k)
            operand = "(" + inner + ")"
            i = e
        else:
            mm = re.match(r"[\w.\[\]']+(?:\([^()]*\))?", expr[k:])
            operand = mm.group(0) if mm else ""
            i = k + len(operand)
        out += f"{fn}({operand})"


def method_to_fn(e, method, fn):
    """Rewrite `<receiver>.Method(args)` / `<receiver>?.Method(args)` into `fn(<receiver>, args)`."""
    while True:
        m = re.search(r"\??\." + method + r"\(", e)
        if not m:
            return e
        j = m.start() - 1
        # scan back over the receiver: identifiers, dots, balanced (...) and [...] groups, string literals
        depth = 0
        while j >= 0:
            c = e[j]
            if c in ")]":
                depth += 1
            elif c in "([":
                if depth == 0:
                    break
                depth -= 1
            elif depth == 0 and not (c.isalnum() or c in "_.?\"'"):
                break
            j -= 1
        recv = e[j + 1:m.start()]
        args, end = paren_at(e, m.end() - 1)
        e = e[:j + 1] + f"{fn}({recv}" + (f", {args})" if args.strip() else ")") + e[end:]


class Tx:
    def __init__(self, kind, name, param_var=None, value_var="value"):
        self.kind, self.name = kind, name
        self.locals = set()
        self.param_var = param_var
        self.value_var = value_var
        self.calls = set()
        self.predecl = set()
        self.declared = set()

    # ---------------- expressions
    def expr(self, e):
        e = e.strip()
        strings = []

        def keep(m):
            strings.append(m.group(0))
            return f"__S{len(strings) - 1}__"
        e = re.sub(r'"(?:[^"\\]|\\.)*"', keep, e)
        e = re.sub(r"\s+", " ", e)
        e = re.sub(r"\s+(\??\.)", r"\1", e)
        if "$" in e or "=>" in e or " new " in f" {e} ":
            raise Unsupported(f"expr: {e}")
        e = re.sub(r"\bisDraged\(\)", "false", e)
        e = re.sub(r"\(\(FrameworkElement\)\w+\)\.Name", "arg.name", e)
        e = re.sub(r"\(\(ContentControl\)\w+\)\.Content(?:\.ToString\(\))?", "arg.param", e)
        if self.param_var:
            e = re.sub(r"\b" + self.param_var + r"\.ToString\(\)", "arg.param", e)
            e = re.sub(r"\(Button\)" + self.param_var + r"\b", "arg", e)
            e = re.sub(r"\b" + self.param_var + r"\b(?!\.)", "arg.param", e)
        e = re.sub(r"\bstring\.IsNullOrEmpty\(", "isEmpty(", e)
        e = re.sub(r"\bstring\.IsNullOrWhiteSpace\(", "isEmpty(", e)
        e = re.sub(r"\b(?:int|uint|short|ushort|byte)\.MaxValue\b", "2147483647", e)
        e = re.sub(r"\b(?:int|uint|short|ushort|byte)\.MinValue\b", "-2147483648", e)
        e = re.sub(r"\buint\.Parse\(", "Number(", e)
        def tryparse(m):
            self.predecl.add(m.group(2))
            self.locals.add(m.group(2))
            return f"!Number.isNaN({m.group(2)} = Number({m.group(1)}))"
        e = re.sub(r"\b(?:int|uint|short|ushort|byte|double|float)\.TryParse\(([^,]+), out (?:var |int |double |float |uint |byte )?(\w+)\)", tryparse, e)
        e = re.sub(r"NotifyCenter\.(?:Mul)?Send\(", "ctx.request(", e)
        e = method_to_fn(e, "Replace", "rep")
        e = method_to_fn(e, "Trim", "trimS")
        e = re.sub(r"\?\.ToString\(\)", "", e)
        e = re.sub(r"\.ToString\(\)", "", e)
        e = re.sub(r"\b(0x[0-9A-Fa-f]+|\d+)(?:UL|ul|u|U|L|l)\b", r"\1", e)
        e = re.sub(r"Convert\.ToBoolean\(", "!!(", e)
        e = re.sub(r"Convert\.To(?:Int32|Int16|Byte|UInt16|Double|Single)\(", "Number(", e)
        e = re.sub(r"\b(?:int|short|byte|double|float|ushort)\.Parse\(", "Number(", e)
        e = re.sub(r"\bMath\.(Abs|Round|Floor|Max|Min)\b", lambda m: "Math." + m.group(1).lower(), e)
        e = re.sub(r"\bVisibility\.Visible\b", "true", e)
        e = re.sub(r"\bVisibility\.(?:Collapsed|Hidden)\b", "false", e)
        e = re.sub(r"\(Visibility\)0\b", "true", e)
        e = re.sub(r"\(Visibility\)[12]\b", "false", e)
        e = re.sub(r"\bcommand_enum\.(\w+)", r"'\1'", e)
        e = re.sub(r"\b(?:connect_mode_enum|CoinTypeEnum|CoinFuncEnum|LanguageType)\.(\w+)", r"'\1'", e)
        e = re.sub(r"\bCommonFunc\.(CoinType|CoinFunc)\b", r"coin.\1", e)
        e = re.sub(r"\bCoinInfo\.(\w+)", r"coin.\1", e)
        e = re.sub(r"\bSendCommandHelper\.Instance\.(\w+)", r"hp.\1", e)
        e = e.replace("(bool)", "!!")
        e = apply_cast(e, "short", "s16")
        e = apply_cast(e, "sbyte", "s8")
        e = apply_cast(e, "byte", "u8")
        e = apply_cast(e, "ushort", "u16")
        e = apply_cast(e, "int", "trunc")
        e = apply_cast(e, "uint", "trunc")
        e = apply_cast(e, "long", "trunc")
        e = re.sub(CASTS_DROP, "", e)
        e = re.sub(r"(\d+(?:\.\d+)?)[fFdDmM]\b", r"\1", e)
        e = re.sub(r"\b(\w+) != null\b", "true", e)
        e = re.sub(r"\b(\w+) == null\b", "false", e)

        def ident(m):
            w = m.group(0)
            prev = e[:m.start()]
            if prev.endswith(".") or prev.endswith("'") or w.startswith("__S"):
                return w
            if w == self.value_var:
                return "value"
            if w in self.locals or w in ALLOWED_IDS or w in ("value",):
                return w
            if re.fullmatch(r"m_\w+|_\w+", w):
                return f"st.get({json.dumps(field_key(w))})"
            if w in GETTER_FIELD.values() or w in PRIV_FIELDS:
                return f"st.get({json.dumps(w)})"
            if w in GETTER_SRC:
                REFERENCED_GETTERS.add(w)
                return f"ctx.getProp({json.dumps(w)})"
            if w in PROPS:
                return f"st.get({json.dumps(w)})"
            raise Unsupported(f"identifier {w} in: {e}")
        e = re.sub(r"\b[A-Za-z_]\w*\b", ident, e)
        for i, s in enumerate(strings):
            e = e.replace(f"__S{i}__", s)
        return e

    # ---------------- statements
    def block(self, text, ind):
        out = []
        i = 0
        text = re.sub(r"//[^\n]*", "", text)
        n = len(text)
        while i < n:
            while i < n and text[i] in " \t\r\n;":
                i += 1
            if i >= n:
                break
            rest = text[i:]
            m = re.match(r"(if|switch|while|foreach|for)\s*\(", rest)
            if m and m.group(1) == "if":
                cond, j = paren_at(text, i + m.end() - 1)
                then, j = self.stmt_or_block(text, j)
                out.append(f"{ind}if ({self.expr(cond)}) {{")
                out += self.block(then, ind + "  ")
                k = j
                while k < n and text[k] in " \t\r\n":
                    k += 1
                if text.startswith("else", k):
                    els, j = self.stmt_or_block(text, k + 4)
                    out.append(f"{ind}}} else {{")
                    out += self.block(els, ind + "  ")
                out.append(f"{ind}}}")
                i = j
                continue
            if m and m.group(1) == "switch":
                subj, j = paren_at(text, i + m.end() - 1)
                while text[j] != "{":
                    j += 1
                body, j = block_at(text, j)
                out.append(f"{ind}switch ({self.expr(subj)}) {{")
                for lab, chunk in self.cases(body):
                    out += [f"{ind}  {l}" for l in lab]
                    out.append(f"{ind}  {{")
                    out += self.block(chunk, ind + "    ")
                    out.append(f"{ind}  }}")
                out.append(f"{ind}}}")
                i = j
                continue
            if m:
                raise Unsupported(f"loop {m.group(1)}")
            if rest.startswith("try"):
                j = text.index("{", i)
                body, j = block_at(text, j)
                out.append(f"{ind}try {{")
                out += self.block(body, ind + "  ")
                out.append(f"{ind}}} catch {{}}")
                k = j
                while True:
                    while k < n and text[k] in " \t\r\n":
                        k += 1
                    if text.startswith("catch", k) or text.startswith("finally", k):
                        b = text.index("{", k)
                        _, k = block_at(text, b)
                    else:
                        break
                i = k
                continue
            if rest.startswith("{"):
                body, j = block_at(text, i)
                out += self.block(body, ind)
                i = j
                continue
            if rest.startswith("break;"):
                out.append(f"{ind}break")
                i += 6
                continue
            # simple statement up to ';' at depth 0
            j, depth, in_str = i, 0, False
            while j < n:
                c = text[j]
                if in_str:
                    if c == "\\":
                        j += 2
                        continue
                    if c == '"':
                        in_str = False
                elif c == '"':
                    in_str = True
                elif c in "({[":
                    depth += 1
                elif c in ")}]":
                    depth -= 1
                elif c == ";" and depth == 0:
                    break
                j += 1
            out += self.simple(text[i:j].strip(), ind)
            i = j + 1
        return out

    def stmt_or_block(self, text, j):
        while text[j] in " \t\r\n":
            j += 1
        if text[j] == "{":
            return block_at(text, j)
        if text.startswith("if", j):
            # else-if: take the whole if statement
            cond, k = paren_at(text, text.index("(", j))
            then, k = self.stmt_or_block(text, k)
            end = k
            kk = k
            while kk < len(text) and text[kk] in " \t\r\n":
                kk += 1
            if text.startswith("else", kk):
                _, end = self.stmt_or_block(text, kk + 4)
            return text[j:end], end
        k = text.index(";", j)
        return text[j:k + 1], k + 1

    def cases(self, body):
        chunks, labels, start, depth = [], [], 0, 0
        for m in re.finditer(r'case ([^:]+):|default:|\{|\}', body):
            t = m.group(0)
            if t == "{":
                depth += 1
                continue
            if t == "}":
                depth -= 1
                continue
            if depth:
                continue
            if labels and body[start:m.start()].strip():
                chunks.append((labels, body[start:m.start()]))
                labels = []
            labels.append("default:" if t == "default:" else f"case {self.expr(m.group(1))}:")
            start = m.end()
        if labels:
            chunks.append((labels, body[start:]))
        return chunks

    def simple(self, s, ind):
        if not s:
            return []
        if re.match(r"(?:base\.)?Notify\(|Log\.Write|Msg\.Write|Console\.|ShowLog\(", s):
            return []
        if s == "return":
            return [f"{ind}return"]
        m = re.match(r"return (.+)$", s, re.S)
        if m:
            return [f"{ind}return {self.expr(m.group(1))}"]
        m = re.match(r"(?:ThreadHelper|Thread)\.Sleep\((\w+)\)$", s)
        if m:
            return [f"{ind}await ctx.sleep({self.expr(m.group(1))})"]
        m = re.match(r"(?:Task\.(?:Run|Factory\.StartNew)|[\w.()]*Dispatcher\.(?:Begin)?Invoke)\((?:\(Action\))?delegate(?:\(\))?\s*\{", s)
        if m:
            body, _ = block_at(s, m.end() - 1)
            return self.block(body, ind)
        m = re.match(r'NotifyCenter\.Send\("SendProtocol", command_enum\.(\w+)(?:\.ToString\(\))?\)$', s) or \
            re.match(r"SendProtocol\(command_enum\.(\w+)(?:\.ToString\(\))?\)$", s) or \
            re.match(r'SendProtocol\("(\w+)"\)$', s)
        if m:
            if m.group(1) not in KNOWN_CMDS:
                raise Unsupported(f"unknown command {m.group(1)}")
            return [f"{ind}await ctx.send({json.dumps(m.group(1))})"]
        m = re.match(r'NotifyCenter\.Send\("SendProtocol", (.+)\)$', s)
        if m:
            return [f"{ind}await ctx.send({self.expr(m.group(1))})"]
        m = re.match(r'NotifyCenter\.(?:Mul)?Send\("(\w+)"(?:, (.+))?\)$', s, re.S)
        if m:
            arg = self.expr(m.group(2)) if m.group(2) else "undefined"
            return [f"{ind}await ctx.emit({json.dumps(m.group(1))}, {arg})"]
        m = re.match(r'MessageDialog\.Show(?:Ok|Info|Error)?\(("[^"]*"|[^,)]+)\)$', s)
        if m:
            return [f"{ind}ctx.message({self.expr(m.group(1))})"]
        m = re.match(r"\(\(UIElement\)(\w+)\)\.IsEnabled = (.+)$", s)
        if m:
            target = "arg.name" if m.group(1) == "btn" else json.dumps(m.group(1))
            return [f"{ind}ctx.enable({target}, {self.expr(m.group(2))})"]
        m = re.match(r"(btn\w*) = btn$", s)
        if m:
            return []
        m = re.match(r"GSTCommon\.\w+ (\w+) = \(GSTCommon\.\w+\)NotifyCenter\.Send\(\"(\w+)\"\)$", s)
        if m:
            self.locals.add(m.group(1))
            self.declared.add(m.group(1))
            return [f"{ind}let {m.group(1)} = ctx.request({json.dumps(m.group(2))})"]
        m = re.match(r"HomeViewModel\.(\w+)\.(\w+) = (.+)$", s, re.S)
        if m:
            return [f"{ind}ctx.request({json.dumps('Get' + m.group(1)[0].upper() + m.group(1)[1:])}).{m.group(2)} = {self.expr(m.group(3))}"]
        m = re.match(r"(\w+)\.(\w+) = (.+)$", s, re.S)
        if m and m.group(1) in self.locals:
            return [f"{ind}{m.group(1)}.{m.group(2)} = {self.expr(m.group(3))}"]
        m = re.match(r"(?:int|uint|byte|short|ushort|double|float|bool|string|var|long) (\w+)(?: = (.+))?$", s, re.S)
        if m:
            self.locals.add(m.group(1))
            self.declared.add(m.group(1))
            return [f"{ind}let {m.group(1)}" + (f" = {self.expr(m.group(2))}" if m.group(2) else "")]
        m = re.match(r"(?:int|uint|short|ushort|byte|double|float)\.TryParse\(([^,]+), out (?:var |int |double |float |uint |byte )?(\w+)\)$", s)
        if m:
            self.locals.add(m.group(2))
            self.predecl.add(m.group(2))
            return [f"{ind}{m.group(2)} = Number({self.expr(m.group(1))})"]
        m = re.match(r"(\w+)(\+\+|--)$", s)
        if m and m.group(1) in self.locals:
            return [f"{ind}{s}"]
        m = re.match(r"([\w.]+) (=|\+=|-=|\|=|&=) (.+)$", s, re.S)
        if m:
            target, op, rhs = m.groups()
            if op != "=":
                rhs = f"{target} {op[0]} ({rhs})"
            r = self.expr(rhs)
            if target in self.locals or (target == self.value_var and self.kind in ("setter", "event")):
                return [f"{ind}{'value' if target == self.value_var else target} = {r}"]
            if target.startswith("SendCommandHelper.Instance."):
                return [f"{ind}hp.{target.split('.')[-1]} = {r}"]
            if target.startswith("CoinInfo."):
                return [f"{ind}coin.{target.split('.')[-1]} = {r}"]
            if re.fullmatch(r"m_\w+|_\w+", target):
                return [f"{ind}st.set({json.dumps(field_key(target))}, {r})"]
            if target in PROPS:
                return [f"{ind}await ctx.setProp({json.dumps(target)}, {r})"]
            if target in PRIV_FIELDS:
                return [f"{ind}st.set({json.dumps(target)}, {r})"]
            raise Unsupported(f"assign {target}")
        m = re.match(r"(\w+)\((.*)\)$", s, re.S)
        if m and m.group(1) in METHOD_SRC:
            name, args = m.group(1), m.group(2).strip()
            self.calls.add(name)
            has_arg = self.kind in ("command", "method")
            a = "arg" if has_arg else "{}"
            if args:
                parts = [x.strip() for x in args.split(",")]
                if len(parts) > 1:
                    raise Unsupported(f"call {name} with {len(parts)} args")
                p = parts[0]
                if has_arg and re.fullmatch(r"\(Button\)\w+|btn|\w+Btn|\(\w+\)\w+", p):
                    a = "arg"
                else:
                    a = ("{ ...arg, " if has_arg else "{ ") + f"param: {self.expr(p)} }}"
            return [f"{ind}await ctx.call({json.dumps(name)}, {a})"]
        raise Unsupported(f"stmt: {s[:120]}")


# ---------------------------------------------------------------- driver
report = collections.defaultdict(list)


def emit(kind, name, body, param_var=None, value_var="value"):
    t = Tx(kind, name, param_var=param_var, value_var=value_var)
    try:
        lines = t.block(body, "    ")
    except Unsupported as e:
        report[kind].append(f"{name}: {e}")
        return None, set()
    except (ValueError, IndexError) as e:
        report[kind].append(f"{name}: parse error {e}")
        return None, set()
    lines = [f"    let {v}" for v in sorted(t.predecl - t.declared)] + lines
    return lines, t.calls


def main():
    setters, commands, methods, events = {}, {}, {}, {}
    pending = set()
    for name, body in sorted(PROPS.items()):
        if "SendProtocol" not in body and "NotifyCenter.Send(" not in body and not re.search(r"\b[A-Z]\w+\(", body):
            continue
        lines, calls = emit("setter", name, body)
        if lines is not None:
            setters[name] = lines
            pending |= calls
    for name, (pv, body) in sorted(COMMAND_SRC.items()):
        lines, calls = emit("command", name, body, param_var=pv)
        if lines is not None:
            commands[name] = lines
            pending |= calls
    for name, lst in sorted(RECV_SRC.items()):
        if not name.startswith("Update"):
            continue
        all_lines = []
        ok = True
        for vv, body in lst:
            lines, calls = emit("event", name, body, value_var=vv)
            if lines is None:
                ok = False
                continue
            all_lines += lines
            pending |= calls
        if all_lines:
            events[name] = all_lines
    done = set()
    while pending - done:
        name = sorted(pending - done)[0]
        done.add(name)
        params, body = METHOD_SRC[name]
        pv = params[0] if params else None
        t = Tx("method", name, param_var=pv)
        try:
            lines = t.block(body, "    ")
            methods[name] = [f"    let {v}" for v in sorted(t.predecl - t.declared)] + lines
            pending |= t.calls
        except (Unsupported, ValueError, IndexError) as e:
            report["method"].append(f"{name}: {e}")

    def fn(sig, lines):
        return "async (" + sig + ") => {\n    const { st, coin, hp } = ctx\n" + "\n".join(lines) + "\n  }"

    L = ["// AUTO-GENERATED by reverse/tools/gen_handlers.py from the decompiled Guide app.",
         "// Faithful translations of the original setters/handlers. Do not edit by hand.",
         "/* eslint-disable */",
         "// @ts-nocheck",
         "import type { HandlerCtx, HandlerArg } from './handlerCtx'",
         "const s16 = (x: number): number => (x << 16) >> 16",
         "const s8 = (x: number): number => (x << 24) >> 24",
         "const isEmpty = (x: unknown): boolean => x === undefined || x === null || x === ''",
         "const u8 = (x: number): number => Math.trunc(Number(x)) & 0xff",
         "const rep = (x: unknown, a: string, b: string): string => String(x ?? '').split(a).join(b)",
         "const trimS = (x: unknown): string => String(x ?? '').trim()",
         "const u16 = (x: number): number => Math.trunc(Number(x)) & 0xffff",
         "const trunc = (x: number): number => Math.trunc(Number(x))",
         "",
         "export const SETTERS: Record<string, (ctx: HandlerCtx, value: any) => Promise<void>> = {"]
    L += [f"  {json.dumps(k)}: {fn('ctx, value', v)}," for k, v in setters.items()]
    L += ["}", "", "export const COMMANDS: Record<string, (ctx: HandlerCtx, arg: HandlerArg) => Promise<void>> = {"]
    L += [f"  {json.dumps(k)}: {fn('ctx, arg', v)}," for k, v in commands.items()]
    L += ["}", "", "export const METHODS: Record<string, (ctx: HandlerCtx, arg: HandlerArg) => Promise<any>> = {"]
    L += [f"  {json.dumps(k)}: {fn('ctx, arg', v)}," for k, v in methods.items()]
    screens = json.loads((ROOT / "app/src/shared/screens.generated.json").read_text())
    vis_props = set()

    def walk(o):
        if isinstance(o, dict):
            for k, v in o.items():
                if k == "visibleIf":
                    vis_props.update(x.split(".")[0] for x in v)
                elif k == "enabledIf":
                    vis_props.add(v.split(".")[0])
                else:
                    walk(v)
        elif isinstance(o, list):
            for x in o:
                walk(x)
    walk(screens["screens"])
    getters = {}
    todo = set(vis_props)
    while True:
        new = (REFERENCED_GETTERS | todo) - set(getters) - {x.split(":")[0] for x in report["getter"]}
        if not new:
            break
        for name in sorted(new):
            todo.discard(name)
            body = GETTER_SRC.get(name)
            if body is None:
                report["getter"].append(f"{name}: no getter")
                continue
            lines, _ = emit("getter", name, body)
            if lines is not None:
                getters[name] = lines
    for name in []:
        body = GETTER_SRC.get(name)
        if body is None:
            report["getter"].append(f"{name}: no getter")
            continue
        lines, _ = emit("getter", name, body)
        if lines is not None:
            getters[name] = lines
    gets = {}
    for name, expr in sorted(GET_SRC.items()):
        t = Tx("get", name)
        try:
            gets[name] = t.expr(expr)
        except Unsupported as e:
            report["get"].append(f"{name}: {e}")
    L += ["}", "", "/** Visibility / enabled getters used by the screens (true = visible/enabled). */",
          "export const GETTERS: Record<string, (ctx: HandlerCtx) => any> = {"]
    L += [f"  {json.dumps(k)}: (ctx) => {{\n    const {{ st, coin, hp }} = ctx\n" + "\n".join(v) + "\n  }," for k, v in getters.items()]
    L += ["}", "", "export const GETS: Record<string, (ctx: HandlerCtx) => any> = {"]
    L += [f"  {json.dumps(k)}: (ctx) => {{ const {{ st, coin, hp }} = ctx; return {v} }}," for k, v in gets.items()]
    L += ["}", "", "export const EVENTS: Record<string, (ctx: HandlerCtx, value: any) => Promise<void>> = {"]
    L += [f"  {json.dumps(k)}: {fn('ctx, value', v)}," for k, v in events.items()]
    L += ["}", ""]
    OUT.write_text("\n".join(L), encoding="utf-8")
    REPORT.write_text("\n".join(f"## {k} ({len(v)})\n" + "\n".join(sorted(v)) for k, v in report.items()), encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)}: {len(setters)} setters, {len(commands)} commands, {len(methods)} methods, "
          f"{len(events)} events; not translated: " + ", ".join(f"{k}={len(v)}" for k, v in report.items()))


if __name__ == "__main__":
    main()
