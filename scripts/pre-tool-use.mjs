#!/usr/bin/env node
import { runHookCli } from '../lib/core/hook-cli.mjs';
import { handlePreToolUse } from '../lib/app/hooks.mjs';

runHookCli('PreToolUse', handlePreToolUse, { decision: 'allow' });
