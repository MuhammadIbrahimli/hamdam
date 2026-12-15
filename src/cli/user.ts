import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { hashPassword } from '../auth/password.ts';
import { db, schema } from '../db/index.ts';

/** npm run user -- <email> <name>: creates the owner or resets their password. */
const [email, ...nameParts] = process.argv.slice(2);
const name = nameParts.join(' ');
if (!email || !name) {
  console.error('Usage: npm run user -- <email> <name>');
  process.exit(1);
}

const password = process.env.HAMDAM_PASSWORD ?? (await ask('Пароль (не меньше 12 символов): '));
if (password.length < 12) {
  console.error('Пароль короче 12 символов.');
  process.exit(1);
}

const passwordHash = await hashPassword(password);
db()
  .insert(schema.users)
  .values({ email: email.toLowerCase(), name, passwordHash })
  .onConflictDoUpdate({ target: schema.users.email, set: { name, passwordHash } })
  .run();
console.info(`Готово: ${email}`);

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: stdin, output: stdout, terminal: true });
  const answer = await rl.question(question);
  rl.close();
  return answer;
}
