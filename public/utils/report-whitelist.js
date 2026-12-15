const SLASH_REGEX_RE = /^\/(.+)\/([a-z]*)$/i;
const RAW_REGEX_HINT_RE =
  /(^\^|\$$|\\[dDwWsSbB.]|\.\*|\.\+|\.\?|\[[^\]]+\]|\([^)]+\)|\||\{[0-9,]+\}|\+)/;

function escapeRegexLiteral(input) {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function classifyWhitelistRule(rawRule) {
  const rule = String(rawRule || '').trim();
  if (SLASH_REGEX_RE.test(rule) || RAW_REGEX_HINT_RE.test(rule)) {
    return 'regex';
  }
  if (rule.includes('*') || rule.includes('?')) {
    return 'wildcard';
  }
  return 'exact';
}

export function compileWhitelistRule(rawRule) {
  const rule = String(rawRule || '').trim();
  if (!rule) {
    throw new Error('白名单规则不能为空');
  }

  const slashMatch = rule.match(SLASH_REGEX_RE);
  if (slashMatch) {
    const [, pattern, rawFlags] = slashMatch;
    const flags = rawFlags.replace(/[gy]/g, '');
    let re;
    try {
      re = new RegExp(pattern, flags);
    } catch (err) {
      throw new Error(`白名单正则表达式无效 "${rule}": ${err?.message || String(err)}`);
    }
    return { raw: rule, kind: 'regex', test: (project) => re.test(project) };
  }

  if (RAW_REGEX_HINT_RE.test(rule)) {
    let re;
    try {
      re = new RegExp(rule);
    } catch (err) {
      throw new Error(`白名单正则表达式无效 "${rule}": ${err?.message || String(err)}`);
    }
    return { raw: rule, kind: 'regex', test: (project) => re.test(project) };
  }

  if (rule.includes('*') || rule.includes('?')) {
    const pattern = rule
      .split(/([*?])/)
      .map((part) => {
        if (part === '*') return '.*';
        if (part === '?') return '.';
        return escapeRegexLiteral(part);
      })
      .join('');
    const re = new RegExp(`^${pattern}$`);
    return { raw: rule, kind: 'wildcard', test: (project) => re.test(project) };
  }

  return { raw: rule, kind: 'exact', test: (project) => project === rule };
}

export function validateWhitelistRule(rawRule) {
  try {
    const compiled = compileWhitelistRule(rawRule);
    return { valid: true, rule: compiled.raw, kind: compiled.kind };
  } catch (err) {
    return { valid: false, error: err?.message || String(err) };
  }
}

export function findMatchingWhitelistRule(project, whitelist = []) {
  const rules = Array.isArray(whitelist)
    ? whitelist.map((r) => String(r || '').trim()).filter(Boolean)
    : [];
  for (const rule of rules) {
    try {
      if (compileWhitelistRule(rule).test(project)) {
        return rule;
      }
    } catch {
      // Ignore invalid rule
    }
  }
  return null;
}

export function isProjectAllowedForReport(project, whitelist = [], excludeProjects = []) {
  if (Array.isArray(excludeProjects) && excludeProjects.includes(project)) {
    return false;
  }
  const rules = Array.isArray(whitelist)
    ? whitelist.map((r) => String(r || '').trim()).filter(Boolean)
    : [];
  if (rules.length === 0) {
    return true;
  }
  for (const rule of rules) {
    try {
      if (compileWhitelistRule(rule).test(project)) {
        return true;
      }
    } catch {
      // Ignore invalid rule during UI preview
    }
  }
  return false;
}
