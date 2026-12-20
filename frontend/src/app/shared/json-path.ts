/**
 * A tolerant JSON scanner (comments and trailing commas allowed, like sing-box accepts) that
 * reports the container stack at a position and every object property with its path and
 * character range. Shared by the schema completion source and the deprecation linter.
 */

export type PathSegment = string | number;

export interface ScanFrame {
  kind: 'object' | 'array';
  /** Path of the container's value (e.g. ['outbounds', 0]). */
  path: PathSegment[];
  /** Key of the object property whose value is being read, once its string closed. */
  pendingKey: string | null;
  /** True once a ':' followed pendingKey, so the scanner is reading a value. */
  valueMode: boolean;
  /** True right after '{' / '[' / ',' — a key or the next element is expected. */
  fresh: boolean;
  /** Elements seen so far in an array (the index the next element gets). */
  index: number;
  /** True while a string token is open at the scan limit (mid-typing). */
  openString: boolean;
}

export interface ScannedProperty {
  key: string;
  /** Range of the key's string token, including the quotes. */
  from: number;
  to: number;
  /** Full path including the key (e.g. ['outbounds', 0, 'type']). */
  path: PathSegment[];
  /** The property's value when it is a complete scalar token (string content, number, ...). */
  valueText?: string;
}

export interface ScanResult {
  frames: ScanFrame[];
  properties: ScannedProperty[];
}

interface RawFrame {
  kind: 'object' | 'array';
  path: PathSegment[];
  pendingKey: string | null;
  valueMode: boolean;
  fresh: boolean;
  index: number;
  openString: boolean;
  /** Value of the property currently being read, when it is a complete scalar. */
  value: string | null;
  /** Range of the open (unclosed) string token, if any. */
  openStringFrom: number;
  /** The last property finishKey recorded, so its value can be filled in once read. */
  lastProp?: ScannedProperty;
}

/**
 * Scans `text` up to `limit` characters. Pass a position to get the context at the cursor;
 * the default scans the whole (possibly incomplete) document.
 */
export function scanJson(text: string, limit: number = text.length): ScanResult {
  limit = Math.max(0, Math.min(limit, text.length));
  const stack: RawFrame[] = [];
  const properties: ScannedProperty[] = [];

  const top = (): RawFrame | undefined => stack[stack.length - 1];

  const pushFrame = (kind: 'object' | 'array', openAt: number): void => {
    const parent: RawFrame | undefined = top();
    const path: PathSegment[] = parent
      ? parent.kind === 'object'
        ? parent.pendingKey != null
          ? [...parent.path, parent.pendingKey]
          : [...parent.path, parent.index]
        : [...parent.path, parent.index]
      : [];
    stack.push({
      kind,
      path,
      pendingKey: null,
      valueMode: false,
      fresh: true,
      index: 0,
      openString: false,
      value: null,
      openStringFrom: -1,
    });
    void openAt;
  };

  /** Records a completed property (key + optional scalar value) and updates the frame. */
  const finishKey = (frame: RawFrame, key: string, from: number, to: number): void => {
    const prop: ScannedProperty = { key, from, to, path: [...frame.path, key] };
    properties.push(prop);
    frame.lastProp = prop;
    frame.pendingKey = key;
    frame.fresh = false;
  };

  /** Fills in the value of the property finishKey recorded, once its scalar token closed. */
  const finishValue = (frame: RawFrame, value: string): void => {
    if (frame.lastProp) frame.lastProp.valueText = value;
    frame.lastProp = undefined;
  };

  let i = 0;
  while (i < limit) {
    const c: string = text[i];
    if (c === '"') {
      // Read a string token; find its end (or the scan limit).
      let j = i + 1;
      let closed = false;
      let content = '';
      while (j < limit) {
        const s: string = text[j];
        if (s === '\\') {
          content += text.slice(j, Math.min(j + 2, limit));
          j += 2;
          continue;
        }
        if (s === '"') {
          closed = true;
          break;
        }
        content += s;
        j++;
      }
      const frame: RawFrame | undefined = top();
      if (!frame) {
        i = closed ? j + 1 : limit;
        continue;
      }
      if (!closed) {
        // Mid-typing string: remember it so mode detection stays correct.
        frame.openString = true;
        frame.openStringFrom = i;
        frame.fresh = false;
        break;
      }
      frame.openString = false;
      if (frame.kind === 'object') {
        if (!frame.valueMode) {
          if (frame.pendingKey == null || frame.value != null) {
            // A key position (first key, or after a previous complete value without ':').
            finishKey(frame, content, i, j + 1);
            frame.value = null;
          }
          // Else: pendingKey set with no ':' yet (malformed); treat the new string as a value?
          // Keep it simple: this is the value of the pending key.
          else {
            frame.value = content;
            frame.fresh = false;
            finishValue(frame, content);
          }
        } else {
          // Value of the pending key.
          frame.value = content;
          frame.valueMode = false;
          frame.pendingKey = null;
          frame.index++;
          frame.fresh = false;
          finishValue(frame, content);
          i = j + 1;
          continue;
        }
      } else {
        frame.value = content;
        frame.index++;
        frame.fresh = false;
      }
      i = j + 1;
      continue;
    }
    if (c === '{') {
      pushFrame('object', i);
      i++;
      continue;
    }
    if (c === '[') {
      pushFrame('array', i);
      i++;
      continue;
    }
    if (c === '}') {
      const frame: RawFrame | undefined = stack.pop();
      if (frame && frame.kind === 'object' && frame.pendingKey != null) frame.pendingKey = null;
      i++;
      continue;
    }
    if (c === ']') {
      stack.pop();
      i++;
      continue;
    }
    if (c === ':') {
      const frame: RawFrame | undefined = top();
      if (frame && frame.kind === 'object') {
        frame.valueMode = true;
        frame.fresh = false;
      }
      i++;
      continue;
    }
    if (c === ',') {
      const frame: RawFrame | undefined = top();
      if (frame) {
        if (frame.kind === 'object') {
          frame.pendingKey = null;
          frame.value = null;
          frame.valueMode = false;
        } else {
          frame.index++;
        }
        frame.fresh = true;
      }
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    // Skip // and /* */ comments outside strings.
    if (c === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
      const line: boolean = text[i + 1] === '/';
      i += 2;
      while (i < limit && (line ? text[i] !== '\n' : !(text[i] === '*' && text[i + 1] === '/'))) i++;
      if (i < limit && !line) i += 2;
      continue;
    }
    // Any other token (number, true, false, null): read it as a scalar value.
    let j = i;
    while (j < limit && !/[\s,:}\]"/]/.test(text[j])) j++;
    const frame: RawFrame | undefined = top();
    if (frame && j > i) {
      frame.value = text.slice(i, j);
      frame.fresh = false;
      if (frame.kind === 'object' && frame.valueMode) {
        frame.valueMode = false;
        frame.pendingKey = null;
        frame.index++;
        finishValue(frame, frame.value);
      } else if (frame.kind === 'array') {
        frame.index++;
      }
    }
    i = j;
  }

  // Expose the stack as immutable snapshots (the cursor context), innermost last.
  const frames: ScanFrame[] = stack.map((f) => ({
    kind: f.kind,
    path: f.path,
    pendingKey: f.pendingKey,
    valueMode: f.valueMode,
    fresh: f.fresh,
    index: f.index,
    openString: f.openString,
  }));
  return { frames, properties };
}

/** The frame the cursor sits in, or null at the document root. */
export function currentFrame(result: ScanResult): ScanFrame | undefined {
  return result.frames[result.frames.length - 1];
}