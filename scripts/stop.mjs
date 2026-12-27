#!/usr/bin/env node
import { runHookCli } from '../lib/core/hook-cli.mjs';
import { handleStop } from '../lib/app/hooks.mjs';

runHookCli('Stop', handleStop, {});
