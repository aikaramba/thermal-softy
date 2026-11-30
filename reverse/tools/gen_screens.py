#!/usr/bin/env python3
"""Turn the original app's screens into data the new UI renders.

Inputs (all produced by our decompilation, see reverse/README.md):
  reverse/decompiled/xaml/Module/views/*.xaml            layouts (from BAML)
  reverse/decompiled/xaml/.../style/en-us.xaml            English strings
  reverse/decompiled/Module/Module.ViewModels/*.cs        property setters

For every control we record its label, type, options/range, the visibility
conditions it inherits, and *what it does*: which protocol command(s) the
original ViewModel setter or command handler sends. Setters that don't match a
known pattern are listed in `unresolved` so they get ported by hand, never lost.

Usage: python3 reverse/tools/gen_screens.py
"""
import json
import pathlib
import re
import xml.etree.ElementTree as ET

ROOT = pathlib.Path(__file__).resolve().parents[2]
XAML = ROOT / "reverse/decompiled/xaml"
VMS = ROOT / "reverse/decompiled/Module/Module.ViewModels"
OUT = ROOT / "app/src/shared/screens.generated.json"
COMMANDS_TS = ROOT / "app/src/shared/protocol/commands.generated.ts"

# Screen id -> (menu label key, view xaml, view-model file(s))
SCREENS = [
    ("image", "menuBar_Image", "imageview.xaml", ["ImageViewModel.cs"]),
    ("diagnosis", "menuBar_Diagnosis", "diagnosticview.xaml", ["DiagnosticViewModel.cs"]),
    ("media", "menuBar_MediaSettings", "mediaview.xaml", ["MediaViewModel.cs"]),
    ("lens", "menuBar_LensCalibration", "lencalibrationview.xaml", ["LenCalibrationViewModel.cs"]),
    ("measure", "menuBar_Temperature", "temperatureview.xaml", ["TemperatureViewModel.cs"]),
    ("advanced", "menuBar_Application", "advanceview.xaml", ["AdvanceViewModel.cs"]),
    ("expert", "menuBar_Expert", "expertview.xaml", ["ExpertViewModel.cs"]),
    ("autofocus", None, "autofocusview.xaml", ["AutofocusViewModel.cs"]),
    ("algorithm", None, "algorithmasic2.xaml", ["AlgorithmASIC2ViewModel.cs"]),
    ("algorithm-uncooled", None, "uncooledalgorithmasic2.xaml", ["AlgorithmASIC2ViewModel.cs"]),
]

# ---------------------------------------------------------------- strings
def load_strings(lang="en-us"):
    t = (XAML / f"UncooledInfraredCameraApplication/style/{lang}.xaml").read_text(encoding="utf-8")
    return {m.group(1): m.group(2) for m in re.finditer(r'<s:String x:Key="([^"]+)">([^<]*)</s:String>', t)}

STR = load_strings()
STR_ZH = load_strings("zh-cn")
KNOWN_CMDS = set(re.findall(r"^  (\w+): \{", COMMANDS_TS.read_text(), re.M))


def resolve_text(v):
    """'{DynamicResource key}' -> English text, '{Binding X}' -> None, literal -> literal."""
    if v is None:
        return None, None
    m = re.fullmatch(r"\{(?:Dynamic|Static)Resource (\w+)\}", v)
    if m:
        return STR.get(m.group(1), m.group(1)), m.group(1)
    if v.startswith("{"):
        return None, None
    return v, None


def binding(v):
    if not v:
        return None
    m = re.match(r"\{Binding (?:Path=)?([A-Za-z0-9_.]+)", v)
    return m.group(1) if m else None


def strip_ns(tag):
    return tag.split("}", 1)[-1]


def parse_xaml(path):
    text = path.read_text(encoding="utf-8")
    # ElementTree needs declared prefixes; the decompiled XAML declares them, but
    # attribute-only prefixes like d: may be missing. Drop unknown-prefix attributes.
    return ET.fromstring(text)


# ---------------------------------------------------------------- view models
def load_vm(files):
    src = "\n".join((VMS / f).read_text(encoding="utf-8") for f in files if (VMS / f).exists())
    props, fields, cmds = {}, {}, {}
    for m in re.finditer(r"\n\tpublic [\w<>\[\], ]+ (\w+)\n\t\{(.*?)\n\t\}\n", src, re.S):
        name, body = m.group(1), m.group(2)
        sm = re.search(r"\n\t\tset\n\t\t\{(.*?)\n\t\t\}", body, re.S)
        props[name] = sm.group(1) if sm else ""
    for m in re.finditer(r"private (?:int|double|float|short|ushort|byte|bool) (m_\w+|_\w+) = ([^;]+);", src):
        fields[m.group(1).lstrip("m_").lstrip("_").lower()] = m.group(2).strip()
    # ICommand handlers: XCmd = new DelegateCommand<...>(Method) / (delegate {...})
    for m in re.finditer(r"(\w+Cmd)\s*=\s*new \w+(?:<[^>]*>)?\((\w+)\)", src):
        cmds[m.group(1)] = m.group(2)
    methods = {m.group(1): m.group(2) for m in re.finditer(r"\n\t(?:private|public) [\w<>]+ (\w+)\([^)]*\)\n\t\{(.*?)\n\t\}\n", src, re.S)}
    return props, fields, cmds, methods, src


SEND = r'(?:NotifyCenter\.Send\("SendProtocol", command_enum\.(\w+)\)|SendProtocol\(command_enum\.(\w+)(?:\.ToString\(\))?\)|SendCommand\(command_enum\.(\w+))'


def sends(body):
    return [a or b or c for a, b, c in re.findall(SEND, body)]


def block_at(text, i):
    """Given index of '{', return (inner_text, index_after_closing_brace)."""
    depth = 0
    for j in range(i, len(text)):
        if text[j] == "{":
            depth += 1
        elif text[j] == "}":
            depth -= 1
            if depth == 0:
                return text[i + 1:j], j + 1
    return text[i + 1:], len(text)


def if_else_blocks(body):
    """Yield (condition, then_block, else_block_or_None) for every if statement."""
    for m in re.finditer(r"\bif \(", body):
        # condition with balanced parentheses
        depth, k = 0, m.end() - 1
        for k in range(m.end() - 1, len(body)):
            if body[k] == "(":
                depth += 1
            elif body[k] == ")":
                depth -= 1
                if depth == 0:
                    break
        cond = body[m.end():k].strip()
        rest = body[k + 1:]
        b = rest.find("{")
        if b < 0 or rest[:b].strip():
            continue
        then, after = block_at(rest, b)
        tail = rest[after:].lstrip()
        els = None
        if tail.startswith("else"):
            t2 = tail[4:].lstrip()
            if t2.startswith("{"):
                els, _ = block_at(t2, 0)
        yield cond, then, els


VAL = r"(?:value|m_\w+|_\w+)"


def classify_setter(body):
    """Return an action description for a property setter, or None."""
    if not body:
        return None
    cmds = sends(body)
    if not cmds:
        ev = re.findall(r'NotifyCenter\.Send\("(Update\w+)"', body)
        if ev:
            return {"kind": "app", "event": ev[0]}
        if re.search(r"MessageDialog|Task\.Run|Thread|SendProtocol|guide_", body):
            return None
        safe = {"IsNullOrEmpty", "Replace", "TryParse", "Parse", "ToString", "Trim", "Format", "Abs", "Round", "Max", "Min"}
        calls = {c for c in re.findall(r"\b([A-Z]\w+)\(", body) if not c.startswith("Notify")} - safe
        if calls:
            return None
        return {"kind": "local"}
    # value -> command via switch
    sw = re.search(r"switch \((?:" + VAL + r")\)\s*\{", body)
    if sw:
        inner, _ = block_at(body, sw.end() - 1)
        mapping = {}
        for case in re.finditer(r"case (\d+):(.*?)(?=case \d+:|default:|\Z)", inner, re.S):
            c = sends(case.group(2))
            if c:
                mapping[int(case.group(1))] = c[0]
        if mapping:
            return {"kind": "map", "map": mapping}
    # if/else on the value or its backing field
    for cond, then, els in if_else_blocks(body):
        if els is None:
            continue
        on, off = sends(then), sends(els)
        if not on or not off:
            continue
        if re.fullmatch(VAL, cond):
            return {"kind": "toggle", "on": on[0], "off": off[0]}
        mm = re.fullmatch(VAL + r" == (\d+)", cond)
        if mm:
            return {"kind": "map", "map": {int(mm.group(1)): on[0]}, "default": off[0]}
        mm = re.fullmatch("!" + VAL, cond)
        if mm:
            return {"kind": "toggle", "on": off[0], "off": on[0]}
    # value written into a command parameter, then the command is sent
    pm = re.search(r"SendCommandHelper\.Instance\.(\w+) = (?:\([^)]*\))?\(?" + VAL + r"\b[^;]*;", body)
    if pm:
        return {"kind": "param", "param": pm.group(1), "command": cmds[0]}
    if len(set(cmds)) == 1:
        return {"kind": "send", "command": cmds[0]}
    return {"kind": "multi", "commands": list(dict.fromkeys(cmds))}


# ---------------------------------------------------------------- layout walk
class Walker:
    def __init__(self, vm):
        self.props, self.fields, self.cmds, self.methods, _ = vm
        self.sections = []
        self.unresolved = []
        self.cur = None

    def section(self, title, key):
        self.cur = {"title": title or key or "General", "items": []}
        self.sections.append(self.cur)

    def item(self, d):
        if self.cur is None:
            self.section(None, None)
        self.cur["items"].append(d)

    def action_for_prop(self, prop):
        if not prop:
            return None
        a = classify_setter(self.props.get(prop, ""))
        if (a is None or a["kind"] == "app") and prop in self.props:
            self.unresolved.append(prop)
        return a

    def action_for_command(self, el):
        cmd = binding(el.get("Command"))
        param = el.get("CommandParameter")
        if cmd == "SendProtocolCmd" and param and not param.startswith("{"):
            return {"kind": "send", "command": param} if param in KNOWN_CMDS else {"kind": "named", "name": param}
        if cmd:
            meth = self.cmds.get(cmd)
            body = self.methods.get(meth, "") if meth else ""
            c = sends(body)
            if c and len(set(c)) == 1 and "CommandParameter" not in body:
                return {"kind": "send", "command": c[0]}
            act = {"kind": "handler", "command": cmd}
            if param and not param.startswith("{"):
                act["param"] = param
            self.unresolved.append(cmd + (f"({param})" if param and not param.startswith("{") else ""))
            return act
        return None

    def num(self, v, default):
        if v is None:
            return default
        b = binding(v)
        if b:
            f = self.fields.get(b.lower())
            try:
                return float(f) if f is not None else default
            except ValueError:
                return default
        try:
            return float(v)
        except ValueError:
            return default

    def walk(self, el, conds, pending_label):
        tag = strip_ns(el.tag)
        a = {strip_ns(k): v for k, v in el.attrib.items()}
        vis = binding(a.get("Visibility"))
        if a.get("Visibility") == "Collapsed":
            return pending_label
        en = binding(a.get("IsEnabled"))
        conds = conds + ([vis] if vis else [])
        extra = {"visibleIf": conds} if conds else {}
        if en:
            extra["enabledIf"] = en
        if a.get("Name") and tag not in ("Grid", "StackPanel", "Border", "Canvas", "Expander"):
            extra["name"] = a["Name"]

        if tag in ("Expander", "TabItem", "GroupBox"):
            title, key = resolve_text(a.get("Header"))
            self.section(title, key)
            pending_label = None
        elif tag == "TextBlock" or tag == "Label":
            text, key = resolve_text(a.get("Text") or a.get("Content"))
            if text and not binding(a.get("Text")):
                return {"text": text.strip("：: "), "key": key}
            if binding(a.get("Text")):
                self.item({"type": "readout", "label": pending_label["text"] if pending_label else None, "bind": binding(a.get("Text")), **extra})
                return None
            return pending_label
        elif tag == "CheckBox":
            prop = binding(a.get("IsChecked"))
            label = resolve_text(a.get("Content"))[0] or (pending_label or {}).get("text")
            self.item({"type": "switch", "label": label, "bind": prop, "action": self.action_for_prop(prop) or self.action_for_command(el), **extra})
            return None
        elif tag == "ComboBox":
            prop = binding(a.get("SelectedIndex")) or binding(a.get("SelectedValue")) or binding(a.get("SelectedItem"))
            opts = []
            for ci in el:
                if strip_ns(ci.tag) == "ComboBoxItem" and ci.get("Visibility") != "Collapsed":
                    opts.append(resolve_text(ci.get("Content"))[0] or "")
            item = {"type": "select", "label": (pending_label or {}).get("text"), "bind": prop, "options": opts, **extra}
            if not opts and binding(a.get("ItemsSource")):
                item["optionsFrom"] = binding(a.get("ItemsSource"))
            item["action"] = self.action_for_prop(prop)
            self.item(item)
            return None
        elif tag == "Slider":
            prop = binding(a.get("Value"))
            self.item({
                "type": "slider", "label": (pending_label or {}).get("text"), "bind": prop,
                "min": self.num(a.get("Minimum"), 0), "max": self.num(a.get("Maximum"), 100),
                "step": self.num(a.get("SmallChange") or a.get("TickFrequency"), 1),
                "action": self.action_for_prop(prop), **extra,
            })
            self.cur["_slider_open"] = True
            return None
        elif tag == "RadioButton":
            label = resolve_text(a.get("Content"))[0]
            prop = binding(a.get("IsChecked"))
            act = self.action_for_command(el) or self.action_for_prop(prop)
            last = self.cur["items"][-1] if self.cur and self.cur["items"] else None
            opt = {"label": label, "bind": prop, "action": act}
            if last and last.get("type") == "radio" and last.get("_parent") == id(self._parent):
                last["options"].append(opt)
            else:
                self.item({"type": "radio", "label": (pending_label or {}).get("text"), "options": [opt], "_parent": id(self._parent), **extra})
            return pending_label
        elif tag == "TextBox":
            prop = binding(a.get("Text"))
            if self.cur and self.cur.pop("_slider_open", False):
                return None  # numeric box that mirrors the preceding slider
            if prop:
                self.item({"type": "number", "label": (pending_label or {}).get("text"), "bind": prop, "action": self.action_for_prop(prop), **extra})
                return None
            return pending_label
        elif tag == "Button":
            label = resolve_text(a.get("Content"))[0]
            act = self.action_for_command(el)
            if label or act:
                self.item({"type": "button", "label": label or (act or {}).get("param") or (act or {}).get("command"), "action": act, **extra})
            return pending_label
        elif tag == "ProgressBar":
            self.item({"type": "progress", "bind": binding(a.get("Value")), **extra})
            return pending_label

        for child in el:
            if strip_ns(child.tag).endswith(".Resources") or strip_ns(child.tag) in ("ResourceDictionary", "Style", "ControlTemplate"):
                continue
            self._parent = el
            pending_label = self.walk(child, conds, pending_label)
        return pending_label


def clean(o):
    if isinstance(o, dict):
        return {k: clean(v) for k, v in o.items() if not (isinstance(k, str) and k.startswith("_")) and v not in (None, [], {})}
    if isinstance(o, list):
        return [clean(x) for x in o]
    return o


def main():
    out = {"strings": {"en": STR, "zh": STR_ZH}, "screens": [], "unresolved": {}}
    totals = {"controls": 0, "wired": 0}
    for sid, menu_key, view, vm_files in SCREENS:
        p = XAML / "Module/views" / view
        root = parse_xaml(p)
        w = Walker(load_vm(vm_files))
        w._parent = root
        w.walk(root, [], None)
        sections = [s for s in clean(w.sections) if s.get("items")]
        for s in sections:
            for it in s["items"]:
                if it["type"] in ("readout", "progress"):
                    continue
                totals["controls"] += 1
                acts = [it.get("action")] + [o.get("action") for o in it.get("options", []) if isinstance(o, dict)]
                if any(x and x.get("kind") in ("send", "map", "toggle", "param", "local") for x in acts):
                    totals["wired"] += 1
        out["screens"].append({"id": sid, "title": STR.get(menu_key, sid) if menu_key else sid, "sections": sections})
        out["unresolved"][sid] = sorted(set(w.unresolved))
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)}: {len(out['screens'])} screens, {totals['controls']} controls, "
          f"{totals['wired']} wired to commands automatically, "
          f"{sum(len(v) for v in out['unresolved'].values())} handlers to port by hand")
    for s in out["screens"]:
        print(f"  {s['id']:20s} sections={len(s['sections']):3d} items={sum(len(x['items']) for x in s['sections']):4d} unresolved={len(out['unresolved'][s['id']])}")


if __name__ == "__main__":
    main()
