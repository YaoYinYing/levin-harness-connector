// Textual append into a JSON array, so every other byte of the file — comments,
// key order, indentation — stays exactly as it was.
//
// Shared by tools/pin-slot.mjs (the installer's `--create`) and
// tools/auto-pin.mjs (the one-click path, when magpie loads the plugin).

// appendToArray puts item last in the array at key. It finds the array's
// closing bracket by scanning the text, so nothing outside the array changes.
export function appendToArray(text, key, item, onFail) {
  const fail = onFail ?? ((m) => { throw new Error(m) });
  const at = text.indexOf(`"${key}"`);
  if (at < 0) fail(`no "${key}" key`);
  const open = text.indexOf("[", at);
  if (open < 0) fail(`${key} is not an array`);
  const close = matchBracket(text, open);
  if (close < 0) fail(`${key} array is not closed`);

  const lineStart = text.lastIndexOf("\n", open) + 1;
  const baseIndent = /^[ \t]*/.exec(text.slice(lineStart))[0];
  const body = text.slice(open + 1, close);
  const memberIndent = /\n([ \t]+)\S/.exec(body)?.[1] ?? baseIndent + "  ";
  const unit = memberIndent.slice(baseIndent.length) || "  ";
  const member = JSON.stringify(item, null, unit)
    .split("\n")
    .map((line, i) => (i === 0 ? line : memberIndent + line))
    .join("\n");

  const empty = body.trim().length === 0;
  const before = text.slice(0, close).replace(/\s+$/, "");
  const comma = empty || before.endsWith(",") ? "" : ",";
  const lead = empty ? "" : "\n";
  return `${before}${comma}${lead}${memberIndent}${member}\n${baseIndent}${text.slice(close)}`;
}

// matchBracket is the index of the bracket closing the one at open, skipping
// brackets inside strings.
export function matchBracket(text, open) {
  let depth = 0;
  let inStr = false;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}
