import { createRequire } from 'node:module';
import type { ValidationRule } from 'graphql';

const require = createRequire(import.meta.url);
const depthLimit = require('graphql-depth-limit') as (max: number) => ValidationRule;

export const MAX_DEPTH = 8;
export const validationRules: ValidationRule[] = [depthLimit(MAX_DEPTH)];
