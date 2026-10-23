import { readFileSync } from 'node:fs';

type Env = Record<string, string | undefined>;

/**
 * Resolves Docker-secret style variables. Any variable X can be given as:
 *   X=value | X__FILE=/run/secrets/x | FILE__X=/run/secrets/x
 * Setting more than one form of the same variable is an error, so there is never a silent winner.
 */
export function resolveFileEnv(env: Env, readFile: (path: string) => string = defaultRead): Env {
  const forms = new Map<string, { direct?: string; suffix?: string; prefix?: string }>();
  const entry = (name: string) => {
    let e = forms.get(name);
    if (!e) forms.set(name, (e = {}));
    return e;
  };

  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || value === '') continue;
    if (key.endsWith('__FILE') && key.length > 6) entry(key.slice(0, -6)).suffix = value;
    else if (key.startsWith('FILE__') && key.length > 6) entry(key.slice(6)).prefix = value;
    else entry(key).direct = value;
  }

  const out: Env = {};
  for (const [name, f] of forms) {
    const set = [
      f.direct !== undefined && name,
      f.suffix !== undefined && `${name}__FILE`,
      f.prefix !== undefined && `FILE__${name}`,
    ].filter(Boolean);
    if (set.length > 1) {
      throw new Error(`Set only one of ${set.join(', ')}.`);
    }
    const file = f.suffix ?? f.prefix;
    if (file !== undefined) {
      try {
        out[name] = readFile(file).replace(/\r?\n$/, '');
      } catch (err) {
        throw new Error(`Could not read ${set[0]} from "${file}": ${(err as Error).message}`, { cause: err });
      }
    } else {
      out[name] = f.direct;
    }
  }
  return out;
}

function defaultRead(path: string): string {
  return readFileSync(path, 'utf8');
}
