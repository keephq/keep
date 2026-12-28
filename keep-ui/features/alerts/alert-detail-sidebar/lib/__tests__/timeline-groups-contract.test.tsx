import * as fs from "fs";
import * as path from "path";

import { GROUPS } from "../timeline-groups";

// The backend module that owns the timeline group classification lives
// outside keep-ui, so resolve it relative to this test file: six levels up
// to the repository root.
const BACKEND_GROUPS_PATH = path.join(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "..",
  "..",
  "keep",
  "api",
  "models",
  "alert_audit_groups.py"
);

// ---------- tolerant parsing helpers ----------

// Removes a trailing Python comment from a line, ignoring '#' characters
// inside quoted strings and honoring backslash escapes.
const stripComment = (line: string): string => {
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === "\\") {
      i++;
      continue;
    }
    if (char === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (char === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (char === "#" && !inDouble && !inSingle) {
      return line.slice(0, i);
    }
  }
  return line;
};

// Reads a quoted Python string starting at `start`; returns the content and
// the index right after the closing quote, or -1 when unterminated.
const readQuoted = (text: string, start: number): [string, number] => {
  const quote = text[start];
  let value = "";
  let i = start + 1;
  while (i < text.length) {
    const char = text[i];
    if (char === "\\") {
      value += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (char === quote) {
      return [value, i + 1];
    }
    value += char;
    i++;
  }
  return [value, -1];
};

type Token =
  | { kind: "string"; value: string }
  | { kind: "open" }
  | { kind: "close" }
  | { kind: "colon" }
  | { kind: "other" };

// Tokenizes the region [start, end), collapsing everything that is not a
// quoted string, a bracket or a colon.
const tokenize = (text: string, start: number, end: number): Token[] => {
  const tokens: Token[] = [];
  let i = start;
  while (i < end && i < text.length) {
    const char = text[i];
    if (char === '"' || char === "'") {
      const [value, next] = readQuoted(text, i);
      if (next < 0) {
        break;
      }
      tokens.push({ kind: "string", value });
      i = next;
      continue;
    }
    if (char === "[" || char === "(" || char === "{") {
      tokens.push({ kind: "open" });
    } else if (char === "]" || char === ")" || char === "}") {
      tokens.push({ kind: "close" });
    } else if (char === ":") {
      tokens.push({ kind: "colon" });
    } else if (!/\s/.test(char) && char !== ",") {
      tokens.push({ kind: "other" });
    }
    i++;
  }
  return tokens;
};

// Returns the index of the bracket that closes the one at `openIndex`,
// skipping quoted strings.
const matchingBracket = (text: string, openIndex: number): number => {
  let depth = 0;
  let i = openIndex;
  while (i < text.length) {
    const char = text[i];
    if (char === '"' || char === "'") {
      const next = readQuoted(text, i)[1];
      if (next < 0) {
        return -1;
      }
      i = next;
      continue;
    }
    if (char === "[" || char === "(" || char === "{") {
      depth++;
    } else if (char === "]" || char === ")" || char === "}") {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
    i++;
  }
  return -1;
};

// Finds the index right after the "=" of a module-level assignment to
// `name`, tolerating an `export` prefix and a single-line type annotation
// like `TIMELINE_GROUP_IDS: list[str] = [...]`.
const findAssignment = (text: string, name: string): number => {
  const pattern = new RegExp(
    `\\b(?:export\\s+)?${name}\\s*(?::\\s*[^=\\n]+)?=\\s*`
  );
  const match = text.match(pattern);
  return match ? (match.index ?? 0) + match[0].length : -1;
};

// Collects the quoted strings between the bracket that opens right after
// `afterAssign` and its matching close.
const collectStringsAfterAssignment = (
  text: string,
  afterAssign: number
): string[] => {
  if (afterAssign < 0) {
    return [];
  }
  let i = afterAssign;
  while (i < text.length && /\s/.test(text[i])) {
    i++;
  }
  if (text[i] !== "[" && text[i] !== "(") {
    return [];
  }
  const end = matchingBracket(text, i);
  if (end < 0) {
    return [];
  }
  return tokenize(text, i + 1, end)
    .filter((token) => token.kind === "string")
    .map((token) => token.value);
};

const parseGroupIds = (text: string): string[] =>
  collectStringsAfterAssignment(
    text,
    findAssignment(text, "TIMELINE_GROUP_IDS")
  );

// Parses `GROUP_ACTIONS = {...}`: each `"group": [...]` or `"group": (...)`
// entry, nested-bracket aware, single-line and multiline forms alike.
const parseGroupActions = (text: string): Record<string, string[]> => {
  const start = findAssignment(text, "GROUP_ACTIONS");
  if (start < 0) {
    return {};
  }
  let i = start;
  while (i < text.length && /\s/.test(text[i])) {
    i++;
  }
  if (text[i] !== "{") {
    return {};
  }
  const end = matchingBracket(text, i);
  if (end < 0) {
    return {};
  }
  const tokens = tokenize(text, i + 1, end);

  const groupActions: Record<string, string[]> = {};
  let currentGroup: string | null = null;
  let depth = 0;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.kind === "open") {
      depth++;
      continue;
    }
    if (token.kind === "close") {
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        currentGroup = null;
      }
      continue;
    }
    if (token.kind !== "string") {
      continue;
    }
    if (depth === 0 && tokens[index + 1]?.kind === "colon") {
      // `"transitions":` opens a new group entry.
      currentGroup = token.value;
      groupActions[currentGroup] = [];
      continue;
    }
    if (depth > 0 && currentGroup) {
      groupActions[currentGroup].push(token.value);
    }
  }
  return groupActions;
};

type BackendGroups = {
  ids: string[];
  groupActions: Record<string, string[]>;
};

// Tolerant parser for the backend module. Works on any bracket layout:
// canonical multiline lists and dicts, everything on one line, type
// annotations, tuples or lists, and comments (including quotes inside
// comments).
const parseBackendGroups = (source: string): BackendGroups => {
  const text = source.split(/\r?\n/).map(stripComment).join("\n");
  return { ids: parseGroupIds(text), groupActions: parseGroupActions(text) };
};

// Matches enum member lines like `    TIGGERED = "alert was triggered"`,
// tolerating single quotes and trailing comments.
const parseEnumMembers = (
  source: string
): { name: string; value: string }[] => {
  const memberRegex =
    /^\s+([A-Z][A-Z0-9_]*)\s*=\s*(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/gm;
  const members: { name: string; value: string }[] = [];
  let match: RegExpExecArray | null;
  while ((match = memberRegex.exec(source)) !== null) {
    members.push({ name: match[1], value: match[2] ?? match[3] });
  }
  return members;
};

// keep-ui can be tested on its own (for example in a container that mounts
// only this directory), without the backend sources next to it. Without
// the file there is nothing to check against, so the contract is skipped
// instead of failing on a missing file. A file that exists but parses to
// nothing must fail below, never skip.
const hasBackendGroups = fs.existsSync(BACKEND_GROUPS_PATH);
// The describe body runs even for a skipped suite, so it must not read the
// module when the file is missing.
const describeContract = hasBackendGroups ? describe : describe.skip;

if (!hasBackendGroups) {
  console.warn(
    `timeline-groups contract test skipped: ${BACKEND_GROUPS_PATH} not found`
  );
}

describeContract(
  "timeline groups vs the backend alert_audit_groups module",
  () => {
    const backend = hasBackendGroups
      ? parseBackendGroups(fs.readFileSync(BACKEND_GROUPS_PATH, "utf8"))
      : { ids: [], groupActions: {} };

    // keep/api/models/action_type.py is the source of truth for audit action
    // values; it sits next to the groups module.
    const actionTypePath = path.join(
      path.dirname(BACKEND_GROUPS_PATH),
      "action_type.py"
    );

    it("parses the backend groups module", () => {
      // A silent empty parse must fail loudly here, not pass vacuously.
      if (backend.ids.length === 0) {
        throw new Error(
          `No TIMELINE_GROUP_IDS entries were parsed from ${BACKEND_GROUPS_PATH}; the parser and the module format are out of sync.`
        );
      }
      expect(backend.ids.length).toBeGreaterThan(0);
      expect(Object.keys(backend.groupActions)).toEqual(backend.ids);
    });

    it("declares the same group ids as the UI, in the same order", () => {
      const uiIds = GROUPS.map((group) => group.id);
      expect(backend.ids).toEqual(uiIds);
    });

    it("covers every non-incident backend action with at least one group", () => {
      const members = parseEnumMembers(fs.readFileSync(actionTypePath, "utf8"));
      // Loud guards: a silently broken member regex must not turn the
      // coverage check into a vacuous pass.
      const memberNames = members.map(({ name }) => name);
      expect(memberNames).toContain("TIGGERED");
      expect(members.length).toBeGreaterThan(20);

      // INCIDENT_* members are written with the incident id as the
      // fingerprint and never appear in the alert sidebar.
      const actionValues = members
        .filter(({ name }) => !name.startsWith("INCIDENT_"))
        .map(({ value }) => value);
      const backendGroupActionValues = Object.values(
        backend.groupActions
      ).flat();

      const missing = actionValues.filter(
        (value) => !backendGroupActionValues.includes(value)
      );
      if (missing.length > 0) {
        throw new Error(
          `Backend audit actions missing from the timeline groups: ${missing.join(
            ", "
          )}. Add them to a group in keep/api/models/alert_audit_groups.py, otherwise the UI can never request them.`
        );
      }
      expect(missing).toEqual([]);
    });
  }
);

describe("backend groups parser on synthetic texts", () => {
  it("parses the canonical multiline form", () => {
    const backend = parseBackendGroups(`TIMELINE_GROUP_IDS = [
    "transitions",
    "status",
]

GROUP_ACTIONS = {
    "transitions": (
        "alert was triggered",
        "alert automatically resolved",
    ),
    "status": [
        "alert acknowledged",
    ],
}
`);
    expect(backend.ids).toEqual(["transitions", "status"]);
    expect(backend.groupActions).toEqual({
      transitions: ["alert was triggered", "alert automatically resolved"],
      status: ["alert acknowledged"],
    });
  });

  it("parses both constants collapsed onto one line", () => {
    const backend = parseBackendGroups(
      `TIMELINE_GROUP_IDS = ["transitions", "status"]
GROUP_ACTIONS = {"transitions": ("alert was triggered",), "status": ["alert acknowledged"]}
`
    );
    expect(backend.ids).toEqual(["transitions", "status"]);
    expect(backend.groupActions).toEqual({
      transitions: ["alert was triggered"],
      status: ["alert acknowledged"],
    });
  });

  it("parses assignments with type annotations", () => {
    const backend = parseBackendGroups(`TIMELINE_GROUP_IDS: list[str] = [
    "transitions",
]

GROUP_ACTIONS: dict[str, tuple[str, ...]] = {
    "transitions": ("alert was triggered",),
}
`);
    expect(backend.ids).toEqual(["transitions"]);
    expect(backend.groupActions).toEqual({
      transitions: ["alert was triggered"],
    });
  });

  it("parses tuples and lists mixed", () => {
    const backend = parseBackendGroups(`GROUP_ACTIONS = {
    "transitions": ("alert was triggered", "alert manually resolved"),
    "status": [
        "alert acknowledged",
        "alert status undone",
    ],
    "dedup": ("alert was deduplicated",),
}
`);
    expect(backend.groupActions).toEqual({
      transitions: ["alert was triggered", "alert manually resolved"],
      status: ["alert acknowledged", "alert status undone"],
      dedup: ["alert was deduplicated"],
    });
  });

  it("ignores comments, including quotes inside comments", () => {
    const backend =
      parseBackendGroups(`# The "dedup" group also holds "alert enriched" rows.
TIMELINE_GROUP_IDS = [
    "transitions",  # the first "group"
]

# "alert enriched" is shared by "enrichment" and "dedup".
GROUP_ACTIONS = {
    "enrichment": (
        "alert enriched",  # only when is_dedup is not TRUE
    ),
}
`);
    expect(backend.ids).toEqual(["transitions"]);
    expect(backend.groupActions).toEqual({ enrichment: ["alert enriched"] });
  });

  it("collects nothing when the constants are absent", () => {
    const backend = parseBackendGroups(
      "OTHER_CONSTANT = ['x']\nSOME_MAPPING = {'key': 'value'}\n"
    );
    expect(backend.ids).toEqual([]);
    expect(backend.groupActions).toEqual({});
  });

  it("parses enum members with single quotes and trailing comments", () => {
    const members = parseEnumMembers(`class ActionType(enum.Enum):
    # the alert was triggered
    TIGGERED = "alert was triggered"
    ACKNOWLEDGE = 'alert acknowledged'  # someone acknowledged
`);
    expect(members).toEqual([
      { name: "TIGGERED", value: "alert was triggered" },
      { name: "ACKNOWLEDGE", value: "alert acknowledged" },
    ]);
  });
});
