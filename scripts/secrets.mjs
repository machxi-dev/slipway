// Keeping secrets out of what the scripts write down: the runner's log and notices, and the log of runs.

/** A text as a regular expression that matches it alone. */
export const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIAL|AUTH(?!OR(?!IZ))|API_?KEY|(^|_)KEY(_|$)|(^|_)PAT$|WEBHOOK|DSN|CONNECTION_?STRING/i;

/** Without the value of any environment variable whose name says it is a secret, nor a password in an address. */
export function masked(text, env) {
  const secrets = Object.entries(env)
    .filter(([name, value]) => SECRET_NAME.test(name) && value)
    .flatMap(([, value]) => [value, ...value.split(/\r?\n/)])
    .map((value) => value.trim())
    .filter((value) => value.length >= 6)
    .sort((a, b) => b.length - a.length);
  const known = secrets.length ? text.replace(new RegExp(secrets.map(literal).join('|'), 'g'), '***') : text;
  return known.replace(/(:\/\/)[^\s/@]*:[^\s/@]*@/g, '$1***@');
}

/** A command's arguments, masked, and without the value of an option whose own name says it is a secret, `--token=…`. */
export const maskedArgs = (args, env) =>
  args.map((arg) => {
    const [, option, name] = /^(--?([\w-]+)=)/.exec(arg) ?? [];
    return option && SECRET_NAME.test(name.replaceAll('-', '_')) ? `${option}***` : masked(arg, env);
  });
