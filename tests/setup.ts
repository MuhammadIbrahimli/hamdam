import { afterEach, beforeEach } from 'vitest';
import { useModel } from '../src/ai/model.ts';
import { openDb, useDb } from '../src/db/index.ts';
import { useMailer } from '../src/mail.ts';
import { useBrowser } from '../src/browser/index.ts';

process.env.NODE_ENV = 'test';

beforeEach(() => {
  useDb(openDb(':memory:'));
});

afterEach(() => {
  useModel(undefined);
  useMailer(undefined);
  useBrowser(undefined);
});
