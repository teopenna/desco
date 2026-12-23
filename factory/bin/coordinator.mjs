#!/usr/bin/env node
// Launcher for factory/cli/coordinator.mts: checks the Node version before any factory code is loaded (#519).
import { requireNode } from './node-version.mjs';

requireNode();
await import('../cli/coordinator.mts');
