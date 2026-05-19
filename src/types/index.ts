/**
 * Type definitions for v0-mcp
 */

import { z } from 'zod';

// v0 API Models
// v0 Platform API models (May 2026): /v1/chats endpoint
// Legacy OpenAI-compatible models (v0-1.x-md) are deprecated and return 404.
export const V0ModelSchema = z.enum(['v0-auto', 'v0-mini', 'v0-pro', 'v0-max', 'v0-max-fast']);
export type V0Model = z.infer<typeof V0ModelSchema>;

// Tool Input Schemas
export const GenerateUISchema = z.object({
  prompt: z.string().min(1, 'Prompt is required'),
  model: V0ModelSchema.default('v0-mini'),
  stream: z.boolean().default(false),
  context: z.string().optional(),
});

export const GenerateFromImageSchema = z.object({
  imageUrl: z.string().url('Valid image URL is required'),
  prompt: z.string().optional(),
  model: V0ModelSchema.default('v0-mini'),
});

export const ChatCompleteSchema = z.object({
  messages: z.array(z.object({
    role: z.enum(['user', 'assistant', 'system']),
    content: z.string(),
  })),
  model: V0ModelSchema.default('v0-mini'),
  stream: z.boolean().default(false),
});

// Tool Input Types
export type GenerateUIInput = z.infer<typeof GenerateUISchema>;
export type GenerateFromImageInput = z.infer<typeof GenerateFromImageSchema>;
export type ChatCompleteInput = z.infer<typeof ChatCompleteSchema>;

// Tool Output Types
export interface ToolResult {
  success: boolean;
  content?: string;
  error?: string;
  metadata?: {
    model?: string;
    usage?: {
      promptTokens?: number;
      completionTokens?: number;
      totalTokens?: number;
    } | undefined;
    errorType?: string | undefined;
    statusCode?: number | undefined;
    retryable?: boolean | undefined;
    context?: string | undefined;
  };
}

// Configuration Types
export interface V0Config {
  apiKey: string;
  baseUrl: string;
  defaultModel: V0Model;
  timeout: number;
}

export interface AppConfig {
  v0: V0Config;
  mcp: {
    serverName: string;
    version: string;
  };
  logging: {
    level: 'debug' | 'info' | 'warn' | 'error';
  };
}