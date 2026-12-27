#!/usr/bin/env node
import { runHookCli } from '../lib/core/hook-cli.mjs';
import { handlePreInvocation } from '../lib/app/hooks.mjs';

runHookCli('PreInvocation', handlePreInvocation, {});
