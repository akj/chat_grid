"""Check and share one preset-shaped item without copying world state."""

from __future__ import annotations

import hashlib
import json
import math
from collections.abc import Iterator
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, get_args

from .choice_list import join_choices, split_choices
from .item_catalog import (
    ITEM_DEFINITIONS,
    ITEM_TYPE_EDITABLE_PROPERTIES,
    ITEM_TYPE_LABELS,
    ITEM_TYPE_PROPERTY_METADATA,
    is_known_item_type,
)
from .item_editor import spoken_field_name, switch_keys
from .item_geometry import ITEM_DIMENSIONS, item_bounds, supports_dimensions
from .item_protection import REFUSALS
from .item_rules.editor import BUILT_IN_VARIABLES, VARIABLE_FIELDS
from .item_rules.kinds.conditions import VARIABLE_REFERENCE
from .item_rules.model import (
    format_variable,
    label_index,
    validate_options,
    validate_rules,
    validate_variables,
)
from .item_rules.prompts import number_limits
from .item_rules.registry import RULE_KINDS
from .item_text import is_placeholder, render
from .items.destination_capability import format_destination, parse_destination
from .items.registry import ITEM_MODULES
from .property_controls import (
    NUMERIC_TEMPLATE_TYPES,
    field_visible,
    is_number_template,
    normalize_number,
    validate_field_value,
)
from .items.rules_capability import RULE_PARAMS
from .protocol_models.items import (
    MAX_TEMPLATE_BYTES,
    MAX_TEMPLATE_TEXT,
    ItemActionDescriptor,
    ItemTemplatePacket,
    ItemTemplateResultPacket,
    WorldItem,
)
from .protocol_models.context_actions import ClientActionExecutor
from .protocol_models.library import MAX_SOUND_NAME_LENGTH
from .sound_sources import SoundKind

if TYPE_CHECKING:
    from .client import ClientConnection
    from .wire_metadata import ItemTemplateImport
    from .item_runtime import ItemRuntime
    from .sound_library import SoundLibrary

# Server deployments may have only part of the client tree and additional local audio.
BUILTIN_SOUND_PATHS = frozenset(
    json.loads(
        Path(__file__).with_name("builtin_sound_paths.json").read_text(encoding="utf-8")
    )
)
TEMPLATE_VERSION = 1
TOO_LARGE = f"This template is larger than the {MAX_TEMPLATE_BYTES // 1024} KB limit."
MAX_TITLE = 80
MAX_PREVIEW_DESTINATIONS = 6
MAX_PREVIEW_SOUNDS = 5
MAX_PREVIEW_ITEM_LINKS = 5
# A rule's action conditions sit eight levels down; nothing authored needs more.
MAX_DEPTH = 16
TEMPLATE_KEYS = ("version", "type", "label", "title", "params")
RULE_KEYS = ("id", "enabled", "when", "conditions", "actions", "cooldownMs")
# Accepted so preset text imports; import always replaces it with the importer.
RULE_AUTHOR = "authorId"
PART_KEYS = {
    "trigger": ("kind", "args"),
    "condition": ("kind", "args", "negate"),
    "action": ("kind", "args", "label", "conditions"),
}
VARIABLE_KEYS = ("name", "valueType", "options", "min", "max", "initial", "shown")
DEPENDENCY_INTRO = "Check these template dependencies."
EXPORT_LABEL = "Export template"
EXPORT_TOOLTIP = (
    "Copy this item's settings, rules and variables as text that a builder "
    "on any grid can import."
)
IMPORT_LABEL = "Import template"
IMPORT_TOOLTIP = (
    "Paste text exported with Export template to check it, then place a new "
    "copy here that you own."
)
# A named item can't travel. What to do differs for the item's owner and for pasted text.
EXPORT_ITEM_REMEDY = (
    "To share it, use the item selected by Choose, a tag or any item, "
    "or remove that part of the rule."
)
IMPORT_ITEM_REMEDY = "Leave that setting empty to choose an item after placing."
RULE_SOUND = "needs a library sound, {result} or a declared variable."
RUN_TIME_SOUND = (
    "A rule chooses its sound when it runs. "
    "If it uses sound names, check that this library has them."
)
SILENT_RULE_SOUND = "Choose a sound in Rules for each Play sound left without one."
STALE_PREVIEW = (
    "This template's preview is out of date. Check it again before placing it."
)


class TemplateError(ValueError):
    """A template the grid refuses, with the reason to tell the player."""


@dataclass(frozen=True)
class ItemTemplate:
    """A checked template, ready to apply to a fresh item of its type."""

    type: str
    label: str
    title: str
    params: dict[str, Any]
    warnings: tuple[str, ...]


def template_param_keys(item_type: str) -> tuple[str, ...]:
    """The params a template of this type may set: editor fields, rules, variables."""
    local = set(getattr(ITEM_MODULES[item_type], "INSTANCE_PARAMS", ()))
    return tuple(
        key
        for key in (
            *ITEM_TYPE_EDITABLE_PROPERTIES[item_type],
            *RULE_PARAMS,
            "stackable",
        )
        if key != "title" and key not in local
    )


def authored_params(item: WorldItem) -> dict[str, Any]:
    """The item's template params: authored values that differ from its type's."""
    defaults = ITEM_DEFINITIONS[item.type].default_params
    dimensions = {name for name, _, _ in ITEM_DIMENSIONS}
    params: dict[str, Any] = {}
    keys = template_param_keys(item.type)
    for key in keys:
        if key in dimensions or key not in item.params:
            continue
        if (
            key not in RULE_PARAMS
            and key in defaults
            and item.params[key] == defaults[key]
        ):
            continue
        if key in RULE_PARAMS and not item.params[key] and not defaults.get(key):
            continue
        params[key] = deepcopy(item.params[key])
    if item.stackable:
        params["stackable"] = True
    if supports_dimensions(item):
        bounds = item_bounds(item)
        for (name, _, _), start, end in zip(ITEM_DIMENSIONS, bounds[:3], bounds[3:]):
            if end != start and name in keys:
                params[name] = end - start + 1
    return params


def export_template(item: WorldItem, library: SoundLibrary) -> str:
    """Return the item as template text, or raise TemplateError naming what can't go."""
    params = authored_params(item)
    data = {
        "version": TEMPLATE_VERSION,
        "type": item.type,
        "label": item.title,
        "title": item.title,
        "params": params,
    }
    # Serialize the checked values, including cleared inactive item references.
    _validate_template(data, library, exporting=True)
    for rule in params.get("rules", []):
        rule.pop(RULE_AUTHOR, None)
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    if _template_size(text) > MAX_TEMPLATE_BYTES:
        # Normal validation fills editor defaults. Leave them implicit when they
        # would otherwise prevent a compact imported item from travelling again.
        data.pop("label")
        for rule in params.get("rules", []):
            for _, part in _located_parts(rule):
                defaults = RULE_KINDS[part["kind"]].resolve({})
                args = part.get("args", {})
                for key in list(args):
                    if key in defaults and args[key] == defaults[key]:
                        del args[key]
                if not args:
                    part.pop("args", None)
            for key, default in (
                ("enabled", True),
                ("conditions", []),
                ("cooldownMs", 0),
            ):
                if rule.get(key) == default:
                    rule.pop(key)
        text = json.dumps(
            data, ensure_ascii=False, separators=(",", ":"), allow_nan=False
        )
    _check_size(text)
    return text


def parse_template(text: str, library: SoundLibrary) -> ItemTemplate:
    """Check a template before applying ordinary type validation to a new item."""
    return _validate_template(_load(text), library)


def _validate_template(
    data: object, library: SoundLibrary, *, exporting: bool = False
) -> ItemTemplate:
    if not isinstance(data, dict):
        raise TemplateError("A template is one JSON object.")
    _only(data, TEMPLATE_KEYS, "A template can't hold")
    version = data.get("version")
    if type(version) is not int or version != TEMPLATE_VERSION:
        raise TemplateError(f"This grid reads template version {TEMPLATE_VERSION}.")
    item_type = data.get("type")
    if not isinstance(item_type, str) or not is_known_item_type(item_type):
        if not isinstance(item_type, str):
            raise TemplateError("The item type must be a name.")
        raise TemplateError(f"Unknown item type {_excerpt(item_type)}.")
    title = data.get("title")
    if not isinstance(title, str) or not 1 <= len(title.strip()) <= MAX_TITLE:
        raise TemplateError(f"A template needs a title of 1 to {MAX_TITLE} characters.")
    label = data.get("label", title)
    if not isinstance(label, str) or not 1 <= len(label.strip()) <= MAX_TITLE:
        raise TemplateError(f"A template needs a label of 1 to {MAX_TITLE} characters.")
    params = data.get("params")
    if not isinstance(params, dict):
        raise TemplateError("A template needs params, even if empty.")
    _only(
        params,
        template_param_keys(item_type),
        f"A {ITEM_TYPE_LABELS[item_type]} template can't set",
    )
    metadata = ITEM_TYPE_PROPERTY_METADATA[item_type]
    for key, value in params.items():
        if key in (*RULE_PARAMS, "emitEffects", "stackable") or key in {
            d[0] for d in ITEM_DIMENSIONS
        }:
            continue
        if metadata[key].get("valueType") == "sound" and isinstance(value, dict):
            continue
        try:
            validate_field_value({"id": key, **metadata[key]}, value)
        except ValueError as exc:
            raise TemplateError(
                f"{spoken_field_name(key).capitalize()}: {exc}"
            ) from exc
    if "ruleVariables" in params:
        _check_variables(params["ruleVariables"])
    if "rules" in params:
        _check_rules(params["rules"])
    # Rule validation works with playable strings. Describe sounds after
    # validation on export and resolve descriptions before validation on import.
    if exporting and "rules" in params:
        params["rules"] = validate_rules(params["rules"])
    problems, sounds = _map_sounds(item_type, params, library, exporting=exporting)
    if not exporting and "rules" in params:
        params["rules"] = validate_rules(params["rules"])
    warnings = _dependencies(item_type, params, problems, exporting=exporting)
    return ItemTemplate(
        type=item_type,
        label=label.strip(),
        title=title.strip(),
        params=params,
        warnings=(*sounds, *warnings),
    )


def _dependencies(
    item_type: str, params: dict, problems: list[str], *, exporting: bool
) -> tuple[str, ...]:
    """Refuse broken references and explain what the new owner must check here.

    A named item never travels, because its ID means nothing on another grid.
    An item setting left unset is work in progress, as it is in the rule editor.
    """
    warnings: list[str] = []
    unset: list[str] = []
    named_item = silent_rule = False
    remaining = 0
    variables = {
        f"var:{v['name']}": format_variable(v["initial"])
        for v in params.get("ruleVariables", [])
    }
    names = {key.casefold() for key in variables}
    placeholders = {entry.label: "" for entry in BUILT_IN_VARIABLES}
    placeholders.update(dict.fromkeys(variables, ""))
    for index, rule in enumerate(params.get("rules", []), 1):
        for where, part in _located_parts(rule):
            kind = RULE_KINDS[part["kind"]]
            place = f"Rule {index}, {where}, {kind.label},"
            args = part.get("args", {})
            for field in kind.fields:
                key = field["id"]
                value = args[key]
                if not field_visible(args, field.get("visibleWhen", {})):
                    # The editor retains hidden choices when a builder switches modes.
                    if field.get("variables") or field.get("choicesFrom") == "items":
                        args[key] = field["default"]
                    continue
                if field["valueType"] == "sound" and value == "":
                    # The rule editor won't save a Play sound that has no sound.
                    silent_rule = True
                if field.get("choicesFrom") == "items":
                    if value:
                        named_item = True
                        problems.append(
                            f"{place} {field['label']} names a particular item."
                        )
                    else:
                        unset.append(f"{place} {field['label']} has no item chosen.")
                elif (
                    field.get("choicesFrom") == "labels"
                    and label_index(rule, value) is None
                ):
                    raise TemplateError(f"{place} has no matching action label.")
                elif field.get(
                    "choicesFrom"
                ) == "switches" and value not in switch_keys(item_type):
                    raise TemplateError(
                        f"{place} needs an on/off setting on this item."
                    )
                if key == "choices" and isinstance(value, str):
                    try:
                        split_choices(value)
                    except ValueError as exc:
                        raise TemplateError(f"{place} {exc}") from exc
                if field.get("variables") and isinstance(value, str):
                    for match in VARIABLE_REFERENCE.finditer(value):
                        if match[0][1:-1].casefold() not in names:
                            raise TemplateError(
                                f"{place} refers to undeclared variable {_excerpt(match[1])}."
                            )
                    if (
                        field["valueType"] in NUMERIC_TEMPLATE_TYPES
                        and is_number_template(field, value)
                        and render(value, placeholders).strip()
                    ):
                        raise TemplateError(
                            f"{place} has an unknown numeric placeholder {_excerpt(value)}."
                        )
            if (
                kind.kind == "set_variable"
                and "var:" + args["name"].casefold() not in names
            ):
                raise TemplateError(f"{place} needs a declared variable.")
            if kind.kind in ("ask", "roll"):
                _check_limits(kind.kind, args, place)
            if kind.kind == "teleport":
                warning = _destination_warning(
                    place, args["destination"], variables, placeholders
                )
                if len(warnings) < MAX_PREVIEW_DESTINATIONS:
                    warnings.append(warning)
                else:
                    remaining += 1
    if problems:
        summary = problems[:5]
        if len(problems) > len(summary):
            summary.append(f"Plus {len(problems) - len(summary)} more.")
        if named_item:
            summary.append(EXPORT_ITEM_REMEDY if exporting else IMPORT_ITEM_REMEDY)
        raise TemplateError(" ".join([DEPENDENCY_INTRO, *summary]))
    if remaining:
        warnings.append(
            f"{_count(remaining, 'more teleport action')}. Review the template text before placing it."
        )
    if unset:
        warnings += unset[:MAX_PREVIEW_ITEM_LINKS]
        if (extra := len(unset) - MAX_PREVIEW_ITEM_LINKS) > 0:
            verb = "has" if extra == 1 else "have"
            warnings.append(
                f"{_count(extra, 'more item setting')} {verb} no item chosen."
            )
        warnings.append("Choose items in Rules after placing.")
    if silent_rule:
        warnings.append(SILENT_RULE_SOUND)
    return tuple(warnings)


def _check_limits(kind: str, args: dict, place: str) -> None:
    """Only compare bounds known before the rule runs."""
    if kind == "ask" and args["answer"] == "text":
        if args["min_length"] > args["max_length"]:
            raise TemplateError(f"{place} Shortest is above Longest.")
        return
    low = args["minimum"]
    high = args["sides" if kind == "roll" else "maximum"]
    if any(isinstance(value, str) and value for value in (low, high)):
        return
    step = args.get("step")
    if problem := number_limits(
        None if low == "" else low,
        None if high == "" else high,
        None if isinstance(step, str) else step,
    ):
        raise TemplateError(f"{place} {problem}")


def _destination_warning(
    place: str, text: str, variables: dict[str, str], placeholders: dict[str, str]
) -> str:
    """A rule can set a variable or produce a result before teleporting."""
    literal = render(text, placeholders)
    if "{" in literal or "}" in literal:
        raise TemplateError(f"{place} has an invalid destination placeholder.")
    if literal != text:
        warning = f"{place} uses a destination calculated at run time."
        try:
            initial = parse_destination(render(text, variables))
        except ValueError:
            return warning
        return f"{warning} Its starting coordinates are {format_destination(initial)}."
    try:
        destination = parse_destination(text)
    except ValueError as exc:
        raise TemplateError(f"{place} {exc}") from exc
    return f"{place} goes to {format_destination(destination)}, a fixed position in this grid."


def _template_size(text: str) -> int:
    try:
        return len(text.encode("utf-8"))
    except UnicodeEncodeError as exc:
        raise TemplateError(
            "This isn't template text. Paste a whole exported template."
        ) from exc


def _check_size(text: str) -> None:
    if _template_size(text) > MAX_TEMPLATE_BYTES:
        raise TemplateError(TOO_LARGE)


def _load(text: str) -> object:
    """Parse strict JSON within the size and depth limits."""
    _check_size(text)
    try:
        data = json.loads(
            text,
            parse_constant=_refuse_constant,
            parse_float=_finite,
            object_pairs_hook=_unique_keys,
        )
    except TemplateError:
        raise
    except RecursionError as exc:
        raise TemplateError("This template nests too deeply.") from exc
    except ValueError as exc:
        raise TemplateError(
            "This isn't template text. Paste a whole exported template."
        ) from exc
    _check_depth(data)
    return data


def _refuse_constant(_name: str) -> float:
    raise TemplateError("Templates hold only finite numbers.")


def _finite(raw: str) -> float:
    value = float(raw)
    if not math.isfinite(value):
        raise TemplateError("Templates hold only finite numbers.")
    return value


def _unique_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        _encodable(key)
        if key in result:
            raise TemplateError(f"A template repeats the key {_excerpt(key)}.")
        result[key] = value
    return result


def _check_depth(data: object) -> None:
    """Refuse deep nesting and text JSON escapes made unencodable."""
    pending: list[tuple[object, int]] = [(data, 1)]
    while pending:
        value, depth = pending.pop()
        if isinstance(value, str):
            _encodable(value)
            continue
        if isinstance(value, int) and abs(value) > 2**53 - 1:
            raise TemplateError("This template contains an oversized number.")
        if not isinstance(value, (dict, list)):
            continue
        if depth > MAX_DEPTH:
            raise TemplateError("This template nests too deeply.")
        if isinstance(value, dict):
            pending.extend((child, depth + 1) for child in value.values())
        else:
            pending.extend((child, depth + 1) for child in value)


def _encodable(text: str) -> None:
    try:
        text.encode("utf-8")
    except UnicodeEncodeError as exc:
        raise TemplateError(
            "This isn't template text. Paste a whole exported template."
        ) from exc


def _excerpt(value: object) -> str:
    """Keep untrusted identifiers short in spoken refusals."""
    if not isinstance(value, str):
        return "unnamed"
    text = " ".join(value.split())
    return text if len(text) <= 60 else text[:60] + "…"


def _only(values: dict[str, Any], allowed: tuple[str, ...], message: str) -> None:
    for key in values:
        if key not in allowed:
            raise TemplateError(f"{message} {_excerpt(key)}.")


def _check_variables(raw: object) -> None:
    if not isinstance(raw, list):
        raise TemplateError("Variables must be a list.")
    for entry in raw:
        if isinstance(entry, dict):
            _only(
                entry,
                VARIABLE_KEYS,
                f"Variable {_excerpt(entry.get('name'))} can't hold",
            )
            if not isinstance(entry.get("name"), str) or not isinstance(
                entry.get("shown", False), bool
            ):
                raise TemplateError(
                    "Check the variable name and Show in properties setting."
                )
            if entry.get("valueType") == "list":
                _check_choices(entry)
            name = _excerpt(entry["name"])
            for key, label in (("min", "Minimum"), ("max", "Maximum")):
                if key in entry and (
                    type(entry[key]) is not int
                    or not -1_000_000 <= entry[key] <= 1_000_000
                ):
                    raise TemplateError(
                        f"Variable {name}, {label} must be a whole number between -1000000 and 1000000."
                    )
            if entry.get("min", -1_000_000) > entry.get("max", 1_000_000):
                raise TemplateError(f"Variable {name}, Minimum is above Maximum.")
    raw[:] = validate_variables(raw)


def _check_choices(entry: dict) -> None:
    """Require a list that can be saved unchanged by the Variables editor."""
    options = entry.get("options")
    try:
        if isinstance(options, str):
            options = split_choices(options)
        if not isinstance(options, list) or not all(
            isinstance(o, str) for o in options
        ):
            raise ValueError("Provide a list of choices.")
        validate_options(options)
        text = join_choices(options)
        validate_field_value(VARIABLE_FIELDS["options"], text)
        if split_choices(text) != options:
            raise ValueError("Remove empty choices or extra spaces.")
    except ValueError as exc:
        raise TemplateError(
            f"Variable {_excerpt(entry['name'])}, Choices. {exc}"
        ) from exc


def _check_rules(raw: object) -> None:
    """Refuse fields and kinds this grid doesn't know before normalizing values."""
    if not isinstance(raw, list):
        raise TemplateError("Rules must be a list.")
    for index, entry in enumerate(raw, 1):
        if not isinstance(entry, dict):
            raise TemplateError("Each rule needs an id.")
        name = entry.get("id")
        if not isinstance(name, str) or not 1 <= len(name) <= 64 or not name.strip():
            raise TemplateError("Each rule needs an id of 1 to 64 characters.")
        # Once-per-person memory keys use ruleId#actionIndex.
        if "#" in name:
            raise TemplateError(f"Rule {index} has a reserved # in its id.")
        if not isinstance(entry.get("enabled", True), bool):
            raise TemplateError(f"Rule {index}: Enabled must be true or false.")
        entry.pop(RULE_AUTHOR, None)
        _only(entry, RULE_KEYS, f"Rule {index} can't hold")
        for where, part in _located_parts(entry, raw_rule=True):
            if not isinstance(part, dict) or not isinstance(part.get("kind"), str):
                raise TemplateError(f"Rule {index}, {where} needs a kind.")
            kind = RULE_KINDS.get(part["kind"])
            if kind is None:
                raise TemplateError(
                    f"Rule {index}, {where} uses {_excerpt(part['kind'])}, which this grid doesn't have."
                )
            place = f"Rule {index}, {where}, {kind.label}"
            _only(
                part,
                PART_KEYS[kind.role],
                f"{place} can't hold",
            )
            if (
                not isinstance(part.get("negate", False), bool)
                or not isinstance(part.get("label", ""), str)
                or not isinstance(part.get("conditions", []), list)
            ):
                raise TemplateError(f"{place} has invalid settings.")
            args = part.get("args", {})
            if not isinstance(args, dict):
                raise TemplateError(f"{place} needs its settings.")
            _only(
                args,
                tuple(field["id"] for field in kind.fields),
                f"{place} can't set",
            )
            # Stored legacy rules clamp written numbers. A new template must
            # reject out-of-range values just like the rule editor does.
            for field in kind.fields:
                key = field["id"]
                if key not in args or (
                    field["valueType"] == "sound" and isinstance(args[key], dict)
                ):
                    continue
                try:
                    args[key] = normalize_number(field, args[key])
                    validate_field_value(field, args[key])
                except ValueError as exc:
                    raise TemplateError(f"{place}, {field['label']}. {exc}") from exc


def _located_parts(
    rule: dict[str, Any], *, raw_rule: bool = False
) -> Iterator[tuple[str, Any]]:
    """Each part of a rule with where it sits, as a player would count it."""
    yield "trigger", rule.get("when")
    conditions = rule.get("conditions", [])
    actions = rule.get("actions", [])
    if raw_rule and (not isinstance(conditions, list) or not isinstance(actions, list)):
        return
    for number, part in enumerate(conditions, 1):
        yield f"condition {number}", part
    for number, action in enumerate(actions, 1):
        yield f"action {number}", action
        nested = action.get("conditions", []) if isinstance(action, dict) else []
        if isinstance(nested, list):
            for inner, part in enumerate(nested, 1):
                yield f"action {number} condition {inner}", part


def _sound_fields(
    item_type: str, params: dict
) -> Iterator[tuple[dict, str, str, bool, bool]]:
    """Storage, key, spoken location and eligibility of each sound.

    The last two say whether the field plays continuously and whether a rule
    resolves it when it runs, as Play sound does.
    """
    for key in params:
        meta = ITEM_TYPE_PROPERTY_METADATA[item_type].get(key, {})
        if meta.get("valueType") == "sound":
            label = str(meta.get("label") or spoken_field_name(key))
            yield (
                params,
                key,
                label[:1].upper() + label[1:],
                meta.get("soundPurpose") == "continuous",
                False,
            )
    for index, rule in enumerate(params.get("rules", []), 1):
        for where, part in _located_parts(rule, raw_rule=True):
            kind = RULE_KINDS[part["kind"]]
            args = part.get("args", {})
            for field in kind.fields:
                key = field["id"]
                if field["valueType"] == "sound" and key in args:
                    place = f"Rule {index}, {where}, {kind.label}, {field['label']}"
                    yield (
                        args,
                        key,
                        place,
                        field.get("soundPurpose") == "continuous",
                        bool(field.get("variables")),
                    )


def _map_sounds(
    item_type: str, params: dict, library: SoundLibrary, *, exporting: bool
) -> tuple[list[str], list[str]]:
    """Never compare source IDs across grids, even for discovered ambiances."""
    problems: list[str] = []
    notices: list[str] = []
    extra_matches = extra_omissions = 0
    run_time = False
    matches: dict[tuple[str, str], str | None] | None = None
    for values, key, place, continuous, by_rule in _sound_fields(item_type, params):
        value = values[key]
        if value == "":
            continue
        if isinstance(value, str):
            if value.startswith("sound:"):
                if not exporting:
                    problems.append(
                        f"{place} needs a sound name and kind instead of a library ID."
                    )
                elif resource := library.find(value[6:]):
                    values[key] = {"name": resource.name, "kind": resource.kind}
                else:
                    problems.append(f"{place} is missing from the sound library.")
            elif (
                value.strip().lower().startswith(("http:", "https:", "data:", "blob:"))
            ):
                problems.append(f"{place} cannot use a web or stream URL.")
            elif by_rule:
                # The rule editor takes {result} or a declared {var:name} here.
                # A rule plays library sounds only, so a file path never plays.
                name = value.strip()[1:-1].casefold()
                if is_placeholder(value) and (
                    name == "result" or name.startswith("var:")
                ):
                    run_time = True
                    values[key] = value.strip()
                else:
                    problems.append(f"{place} {RULE_SOUND}")
            elif value.removeprefix("/") not in BUILTIN_SOUND_PATHS:
                problems.append(f"{place} is not a built-in sound path.")
            continue
        if exporting or not isinstance(value, dict) or value.keys() != {"name", "kind"}:
            raise TemplateError(
                f"{place} {RULE_SOUND}"
                if by_rule
                else f"{place} needs a built-in path or a sound name and kind."
            )
        name, kind = value["name"], value["kind"]
        if (
            not isinstance(name, str)
            or not name.strip()
            or len(name) > MAX_SOUND_NAME_LENGTH
            or kind not in get_args(SoundKind)
        ):
            raise TemplateError(f"{place} has an invalid sound name or kind.")
        if matches is None:
            matches = {}
            for sound in (*library.builtins.values(), *library.resources.values()):
                pair = (sound.name, sound.kind)
                matches[pair] = None if pair in matches else f"sound:{sound.id}"
        reference = matches.get((name, kind))
        if reference:
            try:
                # The library's own checks: a one-shot field takes a recording or
                # a playlist with a usable recording, and a continuous field any
                # source that has playable entries.
                if continuous:
                    library.validate_ambiance(reference)
                else:
                    library.validate_reference(
                        reference, continuous=False, allow_playlist=True
                    )
            except ValueError:
                reference = None
        values[key] = reference or ""
        spoken_name = _excerpt(name)
        if len(notices) >= MAX_PREVIEW_SOUNDS:
            if reference:
                extra_matches += 1
            else:
                extra_omissions += 1
        elif reference:
            notices.append(f"{place} will use the local {kind} {spoken_name}.")
        else:
            notices.append(
                f"{place} has no unique available match. Importing without the {kind} {spoken_name}."
            )
    if extra_matches or extra_omissions:
        notices.append(
            f"{_count(extra_matches + extra_omissions, 'more sound reference')}. "
            f"{extra_matches} matched, {extra_omissions} omitted. Review the template text before placing it."
        )
    if run_time:
        notices.append(RUN_TIME_SOUND)
    return problems, notices


def _count(number: int, noun: str) -> str:
    if number == 0:
        return f"no {noun}s"
    return f"{number} {noun}" + ("" if number == 1 else "s")


def invalid_template_result(payload: dict) -> ItemTemplateResultPacket | None:
    """Correlate a malformed request without echoing the draft or validation dump."""
    request_id = payload.get("requestId")
    action = payload.get("action")
    if (
        not isinstance(request_id, str)
        or not 1 <= len(request_id) <= 128
        or action not in ("export", "preview", "import")
    ):
        return None
    text = payload.get("text")
    return ItemTemplateResultPacket(
        requestId=request_id,
        action=action,
        ok=False,
        message=TOO_LARGE
        if isinstance(text, str) and len(text) > MAX_TEMPLATE_BYTES
        else "Invalid template request.",
    )


class ItemTemplates:
    """Export, preview and import requests, checked against current world state."""

    def __init__(self, runtime: ItemRuntime) -> None:
        """Reuse the runtime's permissions, preparation and placement."""
        self.runtime = runtime

    def import_offer(
        self, client: ClientConnection | None
    ) -> ItemTemplateImport | None:
        """Offer import to creators who can edit the resulting item."""
        if not client or not self.runtime.client_has_permission(client, "item.create"):
            return None
        if not self.runtime._item_action_allowed(client, "edit", own=True):
            return None
        return {
            "label": IMPORT_LABEL,
            "tooltip": IMPORT_TOOLTIP,
            "maxLength": MAX_TEMPLATE_TEXT,
        }

    def export_error(self, client: ClientConnection, item: WorldItem) -> str | None:
        """Why this client may not export the item, or None; offers use the same check."""
        runtime = self.runtime
        if runtime.items.get(item.id) is not item:
            return "Item not found."
        if item.carrierId not in (None, client.id):
            return "Item is carried by another user."
        if runtime._locked(client, item, "edit"):
            return REFUSALS["edit"]
        if not runtime._item_permission(client, item, "edit"):
            return "You do not have permission to edit this item."
        if not runtime.can_edit_definition(client, item):
            return "Detach this item before exporting its shared properties."
        if runtime._locked(client, item, "duplicate"):
            return REFUSALS["duplicate"]
        # Removing a built-in rule is also a rule edit.
        defaults = ITEM_DEFINITIONS[item.type].default_params
        if any(
            item.params.get(key) or defaults.get(key) for key in RULE_PARAMS
        ) and not runtime.client_has_permission(client, "item.rules"):
            return "You do not have permission to share item rules."
        return None

    def export_action(
        self, client: ClientConnection, item: WorldItem
    ) -> ItemActionDescriptor | None:
        """The Export template context action, when this client may export the item."""
        if self.export_error(client, item) is not None:
            return None
        return ItemActionDescriptor(
            id="export_template",
            label=EXPORT_LABEL,
            tooltip=EXPORT_TOOLTIP,
            management=True,
            executor=ClientActionExecutor(adapter="export_template"),
        )

    def prepare(
        self, client: ClientConnection, text: str
    ) -> tuple[WorldItem, ItemTemplate]:
        """Build the item this text would place here now, or raise ValueError.

        Nothing is saved or published, and no rule runs.
        """
        runtime = self.runtime
        if error := runtime.creation_error(client) or runtime._placement_error(client):
            raise ValueError(error)
        # The new item will be the importer's own, so this is known before parsing.
        if not runtime._item_action_allowed(client, "edit", own=True):
            raise ValueError(
                "You need permission to edit your own items to import a template."
            )
        template = parse_template(text, runtime.host.sound_library)
        defaults = ITEM_DEFINITIONS[template.type].default_params
        if any(
            template.params.get(key) or defaults.get(key) for key in RULE_PARAMS
        ) and not runtime.client_has_permission(client, "item.rules"):
            if defaults.get("rules"):
                raise ValueError(
                    f"A {ITEM_TYPE_LABELS[template.type]} includes built-in rules. "
                    "You need permission to write rules to import it."
                )
            raise ValueError(
                "You do not have permission to add item rules or variables."
            )
        item = runtime.prepare_authored_item(
            client, template.type, authored=(template.title, template.params)
        )
        for rule in item.params.get("rules", []):
            rule[RULE_AUTHOR] = item.createdBy
        if not runtime._item_footprint_in_bounds(item):
            raise ValueError("The item footprint does not fit at this position.")
        return item, template

    def describe(
        self, client: ClientConnection, item: WorldItem, template: ItemTemplate
    ) -> tuple[str, str]:
        """The preview to confirm and a token for exactly what it describes.

        The token covers this session, the square, the settings and each sound
        chosen on this grid, so a confirmation places only what its preview said.
        """
        rules = len(item.params.get("rules", []))
        variables = len(item.params.get("ruleVariables", []))
        message = (
            f"Place {item.title}, a {ITEM_TYPE_LABELS[item.type]}, at "
            f"{self.runtime.placement_location(item)}? It has "
            f"{_count(rules, 'rule')} and {_count(variables, 'variable')}."
        )
        if template.label != item.title:
            message = f"Template {template.label}. {message}"
        message = " ".join([message, *template.warnings])
        described = json.dumps([client.id, message, template.params], sort_keys=True)
        return message, hashlib.sha256(described.encode("utf-8")).hexdigest()

    async def handle(
        self, client: ClientConnection, packet: ItemTemplatePacket
    ) -> None:
        """Answer one export, preview or import request."""

        async def reply(
            ok: bool,
            message: str,
            *,
            text: str | None = None,
            item_id: str | None = None,
            preview_token: str | None = None,
        ) -> None:
            await self.runtime.delivery.send(
                client,
                ItemTemplateResultPacket(
                    requestId=packet.requestId,
                    action=packet.action,
                    ok=ok,
                    message=message,
                    text=text,
                    itemId=item_id,
                    previewToken=preview_token,
                ),
            )

        try:
            if packet.action != "import" and not self.runtime.consume_rate_limit(
                client, "item_updates"
            ):
                raise ValueError(
                    "You are checking templates too quickly. Please wait a moment."
                )
            if packet.action == "export":
                item = self.runtime.items.get(packet.itemId or "")
                if item is None:
                    raise ValueError("Item not found.")
                if error := self.export_error(client, item):
                    raise ValueError(error)
                if item.definitionId:
                    # Effective switches can have been changed by a rule on this instance.
                    definition = self.runtime.item_service.definitions[
                        item.definitionId
                    ]
                    item = item.model_copy(update={"params": definition.params})
                text = export_template(item, self.runtime.host.sound_library)
                await reply(
                    True,
                    f"Template for {item.title} is ready.",
                    text=text,
                )
                return
            if not packet.text or not packet.text.strip():
                raise ValueError("Paste a template first.")
            if packet.action == "import" and not self.runtime.consume_rate_limit(
                client, "item_changes"
            ):
                raise ValueError(
                    "You are changing items too quickly. Please wait a moment."
                )
            item, template = self.prepare(client, packet.text)
            message, token = self.describe(client, item, template)
            if packet.action == "import" and packet.previewToken != token:
                raise ValueError(STALE_PREVIEW)
        except ValueError as exc:
            await reply(False, str(exc)[:1000])
            return
        if packet.action == "preview":
            await reply(True, message, preview_token=token)
            return
        message = await self.runtime.place_new_item(client, item)
        await reply(True, message, item_id=item.id)
