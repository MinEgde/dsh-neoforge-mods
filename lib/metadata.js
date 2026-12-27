import { readZipDirectory, readZipEntry } from './zip.js';

/** Parse the small TOML subset used by NeoForge metadata without an external dependency. */
export function parseModsToml(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  const mods = [];
  const dependencyBlocks = [];
  let current = null;
  let index = 0;

  while (index < lines.length) {
    const rawLine = lines[index].trim();
    index += 1;
    if (!rawLine || rawLine.startsWith('#')) continue;

    if (rawLine.startsWith('[')) {
      const header = rawLine.match(/^\[\[\s*([^\]]+?)\s*\]\]\s*(?:#.*)?$/)
        ?? rawLine.match(/^\[\s*([^\]]+?)\s*\]\s*(?:#.*)?$/);
      if (header) {
        const name = header[1].trim();
        if (name === 'mods') {
          current = { kind: 'mod', values: {} };
          mods.push(current.values);
        } else if (name.startsWith('dependencies.')) {
          current = { kind: 'dependency', owner: name.slice('dependencies.'.length), values: {} };
          dependencyBlocks.push(current);
        } else {
          current = null;
        }
        continue;
      }
    }
    if (!current) continue;

    const equals = indexOfOutsideQuotes(rawLine, '=');
    if (equals < 1) continue;
    const key = rawLine.slice(0, equals).trim();
    let rawValue = rawLine.slice(equals + 1).trim();
    let value;

    if (rawValue.startsWith("'''") || rawValue.startsWith('"""')) {
      const delimiter = rawValue.slice(0, 3);
      const rest = rawValue.slice(3);
      const sameLineEnd = rest.indexOf(delimiter);
      if (sameLineEnd >= 0) {
        value = rest.slice(0, sameLineEnd);
      } else {
        const parts = [rest];
        let closed = false;
        while (index < lines.length) {
          const next = lines[index];
          index += 1;
          const end = next.indexOf(delimiter);
          if (end >= 0) {
            parts.push(next.slice(0, end));
            closed = true;
            break;
          }
          parts.push(next);
        }
        if (!closed) continue;
        value = parts.join('\n');
        if (value.startsWith('\n')) value = value.slice(1);
        if (value.endsWith('\n')) value = value.slice(0, -1);
      }
    } else {
      rawValue = stripTomlComment(rawValue).trim();
      value = parseTomlScalar(rawValue);
    }
    current.values[key] = value;
  }

  const normalizedMods = mods
    .filter(mod => typeof mod.modId === 'string' && mod.modId.trim() !== '')
    .map(mod => ({
      modId: String(mod.modId).trim(),
      version: stringOrEmpty(mod.version),
      name: stringOrEmpty(mod.displayName) || String(mod.modId).trim(),
      description: stringOrEmpty(mod.description).trim(),
      authors: stringOrEmpty(mod.authors),
      logoFile: stringOrEmpty(mod.logoFile),
    }));

  const dependencies = dependencyBlocks
    .filter(block => typeof block.values.modId === 'string' && block.values.modId.trim() !== '')
    .map(block => {
      const mandatory = block.values.mandatory !== false;
      const declaredType = stringOrEmpty(block.values.type).toLowerCase();
      return {
        owner: block.owner,
        modId: String(block.values.modId).trim(),
        mandatory,
        type: declaredType || (mandatory ? 'required' : 'optional'),
        versionRange: stringOrEmpty(block.values.versionRange) || stringOrEmpty(block.values.version) || '*',
        side: stringOrEmpty(block.values.side).toLowerCase(),
        ordering: stringOrEmpty(block.values.ordering).toLowerCase(),
      };
    });

  return { mods: normalizedMods, dependencies };
}

function stringOrEmpty(value) {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : String(value);
}

function indexOfOutsideQuotes(text, target) {
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quote !== null) {
      if (quote === '"' && char === '\\') {
        i += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
    } else if (char === target) {
      return i;
    }
  }
  return -1;
}

function stripTomlComment(text) {
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quote !== null) {
      if (quote === '"' && char === '\\') {
        i += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === '#') return text.slice(0, i);
  }
  return text;
}

function parseTomlScalar(raw) {
  const text = raw.trim();
  if (text.startsWith('"')) {
    let end = -1;
    for (let i = 1; i < text.length; i += 1) {
      if (text[i] === '\\') {
        i += 1;
      } else if (text[i] === '"') {
        end = i;
        break;
      }
    }
    if (end < 0) return text.slice(1);
    const quoted = text.slice(0, end + 1);
    try {
      return JSON.parse(quoted);
    } catch {
      return quoted.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
  }
  if (text.startsWith("'")) {
    const end = text.indexOf("'", 1);
    return end < 0 ? text.slice(1) : text.slice(1, end);
  }
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (/^[+-]?\d+$/.test(text)) return Number(text);
  return text;
}

/**
 * Read the NeoForge mod metadata from a JAR buffer and collect nested Jar-in-Jar
 * mod ids so required dependencies satisfied inside the jar are not reported missing.
 */
export function inspectJarBuffer(buffer, depth = 0) {
  const directory = readZipDirectory(buffer);
  const entries = [...directory.values()];
  const metadataEntry = entries.find(entry => entry.name.toLowerCase() === 'meta-inf/neoforge.mods.toml');
  if (!metadataEntry) {
    // NeoForge "locator" jars (Kotlin for Forge, MezzConfig, CustomSkinLoader,
    // Make it Compatible: Sable) wrap the real mod JAR in a nested entry and
    // have no toml of their own. Read the nested build as the install metadata.
    if (depth < 3) {
      const nestedInfos = [];
      for (const entry of entries.filter(item => /^META-INF\/.*\.jar$/i.test(item.name)).slice(0, 32)) {
        try {
          if (entry.uncompressedSize > 96 * 1024 * 1024) continue;
          const nested = readZipEntry(buffer, entry, 96 * 1024 * 1024);
          const nestedInfo = inspectJarBuffer(nested, depth + 1);
          if (nestedInfo.mods.length > 0) nestedInfos.push(nestedInfo);
        } catch {
          // The wrapper also holds ordinary libraries; they have no mod metadata.
        }
      }
      if (nestedInfos.length > 0) {
        const mods = [];
        const seenMods = new Set();
        const dependencies = [];
        const embeddedMods = [];
        const seenEmbedded = new Set();
        for (const nestedInfo of nestedInfos) {
          dependencies.push(...nestedInfo.dependencies);
          for (const mod of nestedInfo.mods) {
            const key = String(mod.modId).toLowerCase();
            if (seenMods.has(key)) continue;
            seenMods.add(key);
            mods.push(mod);
            embeddedMods.push({ modId: mod.modId, version: mod.version, name: mod.name });
            seenEmbedded.add(key);
          }
          for (const embedded of nestedInfo.embeddedMods ?? []) {
            const key = String(embedded.modId).toLowerCase();
            if (seenEmbedded.has(key)) continue;
            seenEmbedded.add(key);
            embeddedMods.push(embedded);
          }
        }
        return {
          mods,
          dependencies,
          embeddedMods,
          hasJarJar: true,
          wrapper: true,
        };
      }
    }
    const legacy = entries.some(entry => entry.name.toLowerCase() === 'meta-inf/mods.toml');
    if (legacy) {
      throw new Error('这是旧版 Forge 模组（只有 META-INF/mods.toml），不是 NeoForge 1.21.1 模组。');
    }
    throw new Error('不是 NeoForge 模组：JAR 中缺少 META-INF/neoforge.mods.toml。');
  }
  const metadataText = readZipEntry(buffer, metadataEntry, 2 * 1024 * 1024).toString('utf8');
  const parsed = parseModsToml(metadataText);
  if (parsed.mods.length === 0) {
    throw new Error('META-INF/neoforge.mods.toml 中没有声明任何 modId。');
  }
  const manifestVersion = readManifestVersion(buffer, directory);
  if (manifestVersion) {
    for (const mod of parsed.mods) mod.version = mod.version.replaceAll('${file.jarVersion}', manifestVersion);
    for (const dependency of parsed.dependencies) {
      dependency.versionRange = dependency.versionRange.replaceAll('${file.jarVersion}', manifestVersion);
    }
  }

  const embeddedMods = [];
  const seenEmbedded = new Set();
  if (depth < 2) {
    const nestedEntries = entries
      .filter(entry => /^META-INF\/(?:jarjar|jar-jar|inner|jars)\/.*\.jar$/i.test(entry.name))
      .slice(0, 32);
    for (const entry of nestedEntries) {
      try {
        if (entry.uncompressedSize > 96 * 1024 * 1024) continue;
        const nested = readZipEntry(buffer, entry, 96 * 1024 * 1024);
        const nestedInfo = inspectJarBuffer(nested, depth + 1);
        for (const mod of [...nestedInfo.mods, ...(nestedInfo.embeddedMods ?? [])]) {
          const key = String(mod.modId).toLowerCase();
          if (seenEmbedded.has(key)) continue;
          seenEmbedded.add(key);
          embeddedMods.push({ modId: mod.modId, version: mod.version, name: mod.name });
        }
      } catch {
        // A malformed optional nested jar should not make the outer jar unreadable.
      }
    }
  }

  return {
    ...parsed,
    embeddedMods,
    hasJarJar: entries.some(entry => /^META-INF\/(?:jarjar|jar-jar|inner|jars)\//i.test(entry.name)),
    wrapper: false,
  };
}

function readManifestVersion(buffer, directory) {
  const manifestEntry = [...directory.values()].find(entry => entry.name.toLowerCase() === 'meta-inf/manifest.mf');
  if (!manifestEntry) return '';
  try {
    const text = readZipEntry(buffer, manifestEntry, 1024 * 1024).toString('utf8');
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^(Implementation-Version|Specification-Version|Bundle-Version):\s*(.+)$/i);
      if (match) return match[2].trim();
    }
  } catch {
    // A malformed manifest does not invalidate the mod metadata.
  }
  return '';
}

function tokenizeVersion(value) {
  let text = String(value).trim().toLowerCase();
  if (text.startsWith('v') && /^v\d/.test(text)) text = text.slice(1);
  const plus = text.indexOf('+');
  if (plus >= 0) text = text.slice(0, plus);
  const tokens = [];
  for (const part of text.split(/[.\-_\s/:]+/)) {
    if (!part) continue;
    const matches = part.match(/\d+|[a-z]+/g) ?? [];
    for (const match of matches) {
      if (/^\d+$/.test(match)) tokens.push(Number(match));
      else tokens.push(match);
    }
  }
  return tokens;
}

const QUALIFIER_RANK = new Map([
  ['dev', -6], ['snapshot', -5], ['alpha', -4], ['a', -4], ['beta', -3], ['b', -3],
  ['milestone', -2], ['m', -2], ['rc', -1], ['cr', -1], ['pre', -1], ['preview', -1],
  ['final', 0], ['ga', 0], ['release', 0],
]);

function compareToken(a, b) {
  const aNumber = typeof a === 'number';
  const bNumber = typeof b === 'number';
  if (aNumber && bNumber) return a === b ? 0 : (a < b ? -1 : 1);
  if (aNumber !== bNumber) return aNumber ? 1 : -1;
  const ar = QUALIFIER_RANK.has(a) ? QUALIFIER_RANK.get(a) : 0;
  const br = QUALIFIER_RANK.has(b) ? QUALIFIER_RANK.get(b) : 0;
  if (ar !== br) return ar < br ? -1 : 1;
  return a === b ? 0 : (a < b ? -1 : 1);
}

/** A pragmatic Maven-ish version comparison for Minecraft mod versions. */
export function compareVersions(a, b) {
  const left = tokenizeVersion(a);
  const right = tokenizeVersion(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    let l = left[i];
    let r = right[i];
    if (l === undefined) l = typeof r === 'number' ? 0 : 'final';
    if (r === undefined) r = typeof l === 'number' ? 0 : 'final';
    const compared = compareToken(l, r);
    if (compared !== 0) return compared;
  }
  return 0;
}

function parseRangeList(range) {
  let text = String(range ?? '').trim();
  if (!text || text === '*' || text.toLowerCase() === 'any' || text.toLowerCase() === 'latest') {
    return [{ lower: null, lowerInclusive: true, upper: null, upperInclusive: true }];
  }
  const ranges = [];
  let index = 0;
  while (index < text.length) {
    while (index < text.length && /[\s,]/.test(text[index])) index += 1;
    if (index >= text.length) break;
    if (text[index] === '[' || text[index] === '(') {
      const lowerInclusive = text[index] === '[';
      let close = -1;
      for (let i = index + 1; i < text.length; i += 1) {
        if (text[i] === ']' || text[i] === ')') {
          close = i;
          break;
        }
      }
      if (close < 0) throw new Error(`版本范围缺少右括号: ${range}`);
      const inner = text.slice(index + 1, close);
      const comma = inner.indexOf(',');
      if (comma < 0) {
        const single = inner.trim();
        if (single) ranges.push({ lower: single, lowerInclusive: true, upper: single, upperInclusive: true });
      } else {
        const lower = inner.slice(0, comma).trim();
        const upper = inner.slice(comma + 1).trim();
        ranges.push({
          lower: lower || null,
          lowerInclusive,
          upper: upper || null,
          upperInclusive: text[close] === ']',
        });
      }
      index = close + 1;
    } else {
      let end = index;
      while (end < text.length && text[end] !== ',' && text[end] !== '[' && text[end] !== '(') end += 1;
      const soft = text.slice(index, end).trim();
      if (soft) ranges.push({ lower: soft, lowerInclusive: true, upper: null, upperInclusive: true });
      index = end;
    }
  }
  if (ranges.length === 0) throw new Error(`无法解析版本范围: ${range}`);
  return ranges;
}

/** Test a version against a Maven-style range list such as "[21.1,21.2)". */
export function versionSatisfies(version, range) {
  for (const part of parseRangeList(range)) {
    const lowerOk = part.lower === null
      || compareVersions(version, part.lower) > 0
      || (part.lowerInclusive && compareVersions(version, part.lower) === 0);
    const upperOk = part.upper === null
      || compareVersions(version, part.upper) < 0
      || (part.upperInclusive && compareVersions(version, part.upper) === 0);
    if (lowerOk && upperOk) return true;
  }
  return false;
}

function hasExclusiveUpperAtTarget(range, target) {
  try {
    return parseRangeList(range).some(part =>
      part.upper !== null
      && !part.upperInclusive
      && compareVersions(part.upper, target) === 0);
  } catch {
    return false;
  }
}

/**
 * Check a JAR's declared loader/game versions and required dependencies.
 * Missing ordinary required dependencies are returned separately because a
 * caller may still be able to install them from Modrinth or the inbox.
 */
export function checkCompatibility(metadata, { gameVersion, loaderVersion, installedMods = [] }) {
  const installed = new Map();
  for (const mod of installedMods) {
    for (const id of mod.modIds ?? [mod.modId]) {
      if (id) installed.set(String(id).toLowerCase(), mod);
    }
  }
  const embedded = new Map();
  for (const mod of metadata.embeddedMods ?? []) embedded.set(String(mod.modId).toLowerCase(), mod);
  for (const mod of metadata.mods) embedded.set(String(mod.modId).toLowerCase(), mod);

  const issues = [];
  const warnings = [];
  const missingDependencies = [];
  const seenMissing = new Set();

  for (const dep of metadata.dependencies) {
    const id = dep.modId.toLowerCase();
    const range = dep.versionRange || '*';
    if (dep.type === 'incompatible') {
      // Some jars declare the libraries they bundle (for example Sable ships
      // sablecompanion) as incompatible so a second standalone copy is not
      // loaded. That is not a conflict with the jar's own embedded copy.
      if (installed.has(id) && !embedded.has(id)) {
        const found = installed.get(id);
        issues.push(`与已安装的 ${dep.modId}${found.version ? ` ${found.version}` : ''} 不兼容（模组声明了 incompatible 依赖）。`);
      }
      continue;
    }
    if (dep.type !== 'required' || dep.side === 'client') continue;

    if (id === 'minecraft' || id === 'neoforge') {
      const actual = id === 'minecraft' ? gameVersion : loaderVersion;
      try {
        if (!versionSatisfies(actual, range)) {
          if (hasExclusiveUpperAtTarget(range, actual)) {
            warnings.push(`${dep.modId} 声明范围 ${range} 的排他上界正好等于当前 ${actual}；按 NeoForge 实际接受同类元数据（例如 JEI）的行为放行，请留意。`);
          } else {
            issues.push(`需要 ${id === 'minecraft' ? 'Minecraft' : 'NeoForge'} ${range}，当前目标是 ${actual}。`);
          }
        }
      } catch (error) {
        warnings.push(`无法解析 ${dep.modId} 的版本范围 ${range}: ${error.message}`);
      }
      continue;
    }

    if (embedded.has(id)) continue;
    const found = installed.get(id);
    if (!found) {
      const key = `${id}@${range}`;
      if (!seenMissing.has(key)) {
        seenMissing.add(key);
        missingDependencies.push({ modId: dep.modId, versionRange: range });
      }
      continue;
    }
    if (found.version && range && range !== '*') {
      try {
        if (!versionSatisfies(found.version, range)) {
          issues.push(`依赖 ${dep.modId} 需要版本 ${range}，已安装的是 ${found.version}。`);
        }
      } catch (error) {
        warnings.push(`无法解析 ${dep.modId} 的版本范围 ${range}: ${error.message}`);
      }
    }
  }

  return { compatible: issues.length === 0, issues, warnings, missingDependencies };
}
