export const DEFAULT_REPORT_WHITELIST: readonly string[] = [];

export type WhitelistRuleKind = 'exact' | 'wildcard' | 'regex';

export interface CompiledWhitelistRule {
  raw: string;
  kind: WhitelistRuleKind;
  test: (project: string) => boolean;
}

const SLASH_REGEX_RE = /^\/(.+)\/([a-z]*)$/i;
const RAW_REGEX_HINT_RE = /(^\^|\$$|\\[dDwWsSbB.]|\.\*|\.\+|\.\?|\[[^\]]+\]|\([^)]+\)|\||\{[0-9,]+\}|\+)/;

function escapeRegexLiteral(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function classifyWhitelistRule(rawRule: string): WhitelistRuleKind {
  const rule = rawRule.trim();
  if (SLASH_REGEX_RE.test(rule) || RAW_REGEX_HINT_RE.test(rule)) {
    return 'regex';
  }
  if (rule.includes('*') || rule.includes('?')) {
    return 'wildcard';
  }
  return 'exact';
}

export function compileWhitelistRule(rawRule: string): CompiledWhitelistRule {
  const rule = rawRule.trim();
  if (!rule) {
    throw new Error('白名单规则不能为空');
  }

  const slashMatch = rule.match(SLASH_REGEX_RE);
  if (slashMatch) {
    const [, pattern, rawFlags] = slashMatch;
    // Strip stateful flags (g/y) so repeated .test() calls remain deterministic
    const flags = rawFlags.replace(/[gy]/g, '');
    let re: RegExp;
    try {
      re = new RegExp(pattern, flags);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`白名单正则表达式无效 "${rule}": ${detail}`);
    }
    return {
      raw: rule,
      kind: 'regex',
      test: (project: string) => re.test(project),
    };
  }

  if (RAW_REGEX_HINT_RE.test(rule)) {
    let re: RegExp;
    try {
      re = new RegExp(rule);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`白名单正则表达式无效 "${rule}": ${detail}`);
    }
    return {
      raw: rule,
      kind: 'regex',
      test: (project: string) => re.test(project),
    };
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
    return {
      raw: rule,
      kind: 'wildcard',
      test: (project: string) => re.test(project),
    };
  }

  return {
    raw: rule,
    kind: 'exact',
    test: (project: string) => project === rule,
  };
}

export function normalizeWhitelistRules(rules: readonly string[]): string[] {
  return [...new Set(rules.map((r) => r.trim()).filter(Boolean))];
}

export function validateWhitelistRules(
  rules: readonly string[],
): { valid: true; rules: string[] } | { valid: false; error: string; invalidRule: string } {
  const cleaned = normalizeWhitelistRules(rules);
  for (const rule of cleaned) {
    try {
      compileWhitelistRule(rule);
    } catch (err) {
      return {
        valid: false,
        error: err instanceof Error ? err.message : String(err),
        invalidRule: rule,
      };
    }
  }
  return { valid: true, rules: cleaned };
}

export function compileWhitelistRules(rules: readonly string[]): CompiledWhitelistRule[] {
  const compiled: CompiledWhitelistRule[] = [];
  for (const rule of normalizeWhitelistRules(rules)) {
    try {
      compiled.push(compileWhitelistRule(rule));
    } catch {
      // Ignore corrupted persisted rule instead of crashing reporting
    }
  }
  return compiled;
}

export function findMatchingWhitelistRule(
  project: string,
  rules: readonly string[],
): string | null {
  for (const rule of compileWhitelistRules(rules)) {
    if (rule.test(project)) {
      return rule.raw;
    }
  }
  return null;
}

export function matchWhitelistRules(project: string, rules: readonly string[]): boolean {
  const compiled = compileWhitelistRules(rules);
  if (compiled.length === 0) return true;
  return compiled.some((r) => r.test(project));
}

export function isProjectAllowedForReport(
  project: string,
  whitelist: readonly string[],
  excludeProjects: readonly string[] = [],
): boolean {
  if (excludeProjects.includes(project)) {
    return false;
  }
  const normalized = normalizeWhitelistRules(whitelist);
  if (normalized.length === 0) {
    return true;
  }
  return compileWhitelistRules(normalized).some((r) => r.test(project));
}
