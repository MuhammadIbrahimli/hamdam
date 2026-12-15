import { afterEach, beforeEach } from 'vitest';
import { useModel } from '../src/ai/model.ts';
import { openDb, useDb } from '../src/db/index.ts';
import { useMailer } from '../src/mail.ts';
import { useBrowser } from '../src/browser/index.ts';
import { forgetAccessTokens } from '../src/google/oauth.ts';
import { useHttp } from '../src/http.ts';
import { resetPushKeys, usePushSender } from '../src/push.ts';
import { useMcpConnector } from '../src/plugins/mcp.ts';
import { useTelegramToken } from '../src/telegram/api.ts';
import { resetTelegramState } from '../src/telegram/bot.ts';
import { useTranscriber } from '../src/telegram/voice.ts';

process.env.NODE_ENV = 'test';

beforeEach(() => {
  useDb(openDb(':memory:'));
});

afterEach(() => {
  useModel(undefined);
  useMailer(undefined);
  useBrowser(undefined);
  useHttp(undefined);
  usePushSender(undefined);
  forgetAccessTokens();
  resetPushKeys();
  useMcpConnector(undefined);
  resetTelegramState();
  useTelegramToken(undefined);
  useTranscriber(undefined);
});
