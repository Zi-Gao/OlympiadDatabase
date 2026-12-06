import { pinyin } from "pinyin-pro";

const COMPOUND_SURNAMES: Record<string, [string, string]> = {
  尉迟: ["yu", "chi"],
  万俟: ["mo", "qi"],
  单于: ["chan", "yu"],
  长孙: ["zhang", "sun"],
  乐正: ["yue", "zheng"],
  澹台: ["tan", "tai"],
};

const surnameCharCache = new Map<string, string>();
const normalCharCache = new Map<string, string>();

function normalizeAscii(s: string): string {
  return s
    .toLowerCase()
    .replace(/ü/g, "v")
    .replace(/[^a-z0-9]/g, "");
}

function getCharPinyin(ch: string, isFirst: boolean): string {
  const code = ch.charCodeAt(0);
  if (code < 128) {
    return ch.toLowerCase();
  }
  const cache = isFirst ? surnameCharCache : normalCharCache;
  let py = cache.get(ch);
  if (py === undefined) {
    py = pinyin(ch, {
      toneType: "none",
      v: true,
      mode: isFirst ? "surname" : "normal",
    })
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
    cache.set(ch, py);
  }
  return py;
}

export interface NamePinyinEntry {
  full: string;
  initials: string;
}

export function getNamePinyin(name: string): NamePinyinEntry {
  const s = name.trim();
  if (!s) return { full: "", initials: "" };

  let full = "";
  let initials = "";
  let startIdx = 0;

  if (s.length >= 2) {
    const prefix2 = s.slice(0, 2);
    const compound = COMPOUND_SURNAMES[prefix2];
    if (compound) {
      full += compound[0] + compound[1];
      initials += compound[0][0] + compound[1][0];
      startIdx = 2;
    }
  }

  for (let i = startIdx; i < s.length; i++) {
    const ch = s[i];
    if (ch === " " || ch === "·" || ch === "・" || ch === "-" || ch === ".") continue;
    const py = getCharPinyin(ch, i === 0);
    if (py) {
      full += py;
      initials += py[0];
    }
  }

  return { full, initials };
}

interface DictPinyinIndex {
  full: string[];
  initials: string[];
}

const dictIndexCache = new WeakMap<string[], DictPinyinIndex>();

function getOrBuildDictPinyinIndex(names: string[]): DictPinyinIndex {
  let idx = dictIndexCache.get(names);
  if (idx) return idx;

  const n = names.length;
  const full = new Array<string>(n);
  const initials = new Array<string>(n);
  full[0] = "";
  initials[0] = "";

  for (let i = 1; i < n; i++) {
    const name = names[i];
    if (!name) {
      full[i] = "";
      initials[i] = "";
      continue;
    }
    const entry = getNamePinyin(name);
    full[i] = entry.full;
    initials[i] = entry.initials;
  }

  idx = { full, initials };
  dictIndexCache.set(names, idx);
  return idx;
}

/** True if all characters of needle appear in haystack in order (e.g. "张明" in "张小明"). */
function isOrderedSubsequence(needle: string, haystack: string): boolean {
  if (needle.length === 0) return true;
  if (needle.length > haystack.length) return false;
  let j = 0;
  for (let i = 0; i < haystack.length && j < needle.length; i++) {
    if (haystack[i] === needle[j]) j++;
  }
  return j === needle.length;
}

/** Fast O(min(m, n)) check for Levenshtein edit distance <= 1 (1 substitution, insertion, or deletion). */
function isEditDistanceAtMost1(a: string, b: string): boolean {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 1) return false;

  if (m === n) {
    let diffs = 0;
    for (let i = 0; i < m; i++) {
      if (a[i] !== b[i]) {
        diffs++;
        if (diffs > 1) return false;
      }
    }
    return diffs <= 1;
  }

  // Ensure shorter is s1, longer is s2
  const s1 = m < n ? a : b;
  const s2 = m < n ? b : a;
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < s1.length && j < s2.length) {
    if (s1[i] === s2[j]) {
      i++;
      j++;
    } else if (!skipped) {
      skipped = true;
      j++;
    } else {
      return false;
    }
  }
  return true;
}

/**
 * Build a Uint8Array match mask over the 1-based name dictionary for
 * initials, pinyin, or fuzzy name search modes.
 */
export function buildNameMatchMask(
  names: string[],
  rawQuery: string,
  mode: "initials" | "pinyin" | "fuzzy"
): { mask: Uint8Array; hits: number } {
  const mask = new Uint8Array(names.length);
  const q = rawQuery.trim();
  if (!q) return { mask, hits: 0 };

  const idx = getOrBuildDictPinyinIndex(names);
  const { full, initials } = idx;
  const qLower = q.toLowerCase();
  const qAscii = normalizeAscii(q);
  const hasAsciiLetters = /[a-zA-Z]/.test(q);
  const hasCjk = /[\u4e00-\u9fff]/.test(q);
  let hits = 0;

  if (mode === "initials") {
    // Support pure initials ("zxm") or Chinese input converted to its initials ("张小明" -> "zxm")
    const targetInitials = hasCjk ? getNamePinyin(q).initials : qAscii;
    if (!targetInitials) return { mask, hits: 0 };
    for (let i = 1; i < names.length; i++) {
      const ini = initials[i];
      if (ini && ini.includes(targetInitials)) {
        mask[i] = 1;
        hits++;
      }
    }
    return { mask, hits };
  }

  if (mode === "pinyin") {
    const targetFull = hasCjk ? getNamePinyin(q).full : qAscii;
    if (!targetFull) return { mask, hits: 0 };
    // Space-separated syllables e.g. "zhang xiao"
    const tokens = !hasCjk && /\s+/.test(q)
      ? q
          .toLowerCase()
          .replace(/ü/g, "v")
          .split(/\s+/)
          .map((t) => t.replace(/[^a-z0-9]/g, ""))
          .filter(Boolean)
      : null;

    for (let i = 1; i < names.length; i++) {
      const f = full[i];
      if (!f) continue;
      if (f.includes(targetFull)) {
        mask[i] = 1;
        hits++;
        continue;
      }
      if (tokens && tokens.length > 1) {
        let pos = 0;
        let ok = true;
        for (const tok of tokens) {
          const found = f.indexOf(tok, pos);
          if (found === -1) {
            ok = false;
            break;
          }
          pos = found + tok.length;
        }
        if (ok) {
          mask[i] = 1;
          hits++;
          continue;
        }
      }
      // Also allow typing initials in pinyin mode for convenience
      if (!hasCjk && targetFull.length <= 5 && initials[i].startsWith(targetFull)) {
        mask[i] = 1;
        hits++;
      }
    }
    return { mask, hits };
  }

  // mode === "fuzzy"
  if (hasAsciiLetters && !hasCjk) {
    if (!qAscii) return { mask, hits: 0 };
    for (let i = 1; i < names.length; i++) {
      const name = names[i];
      const f = full[i];
      const ini = initials[i];
      if (
        name.toLowerCase().includes(qLower) ||
        (f && f.includes(qAscii)) ||
        (ini && ini.includes(qAscii)) ||
        (qAscii.length >= 2 && f && isOrderedSubsequence(qAscii, f))
      ) {
        mask[i] = 1;
        hits++;
      }
    }
    return { mask, hits };
  }

  // Chinese (or mixed) fuzzy search:
  // 1) substring, 2) ordered subsequence ("张明" -> "张小明"),
  // 3) edit distance <= 1 ("张伟" <-> "张玮"), 4) homophone exact pinyin ("张伟" <-> "章玮")
  const qFull = getNamePinyin(q).full;
  const allowEdit1 = q.length >= 2;
  const allowHomophone = q.length >= 2 && qFull.length >= 4;

  for (let i = 1; i < names.length; i++) {
    const name = names[i];
    if (!name) continue;
    if (
      name.includes(q) ||
      (q.length >= 2 && name.length >= q.length && isOrderedSubsequence(q, name)) ||
      (allowEdit1 && name.length >= 2 && isEditDistanceAtMost1(q, name)) ||
      (allowHomophone && full[i] === qFull)
    ) {
      mask[i] = 1;
      hits++;
    }
  }
  return { mask, hits };
}

/**
 * Lightweight matcher for filtering person leaderboards by Chinese name,
 * pinyin, initials, or extra metadata (schools/region/award).
 */
export function matchesPersonKeyword(
  name: string,
  extraHaystack: string,
  rawQuery: string
): boolean {
  const q = rawQuery.trim();
  if (!q) return true;
  const qLower = q.toLowerCase();
  if (name.toLowerCase().includes(qLower) || extraHaystack.toLowerCase().includes(qLower)) {
    return true;
  }
  const qAscii = normalizeAscii(q);
  if (qAscii && /[a-zA-Z]/.test(q)) {
    const py = getNamePinyin(name);
    if (py.full.includes(qAscii) || py.initials.includes(qAscii)) {
      return true;
    }
  }
  if (q.length >= 2 && /[\u4e00-\u9fff]/.test(q)) {
    if (isOrderedSubsequence(q, name)) return true;
    if (name.length >= 2 && isEditDistanceAtMost1(q, name)) return true;
  }
  return false;
}
