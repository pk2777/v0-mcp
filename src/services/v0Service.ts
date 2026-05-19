/**
 * v0 Platform API Service (May 2026)
 *
 * Uses the current /v1/chats endpoint. The legacy OpenAI-compatible
 * /v1/chat/completions endpoint with v0-1.x-md models was deprecated
 * and returns 404 since v0 Platform API GA.
 *
 * Docs: https://v0.app/docs/api/platform
 */

import { config } from '../config/index.js';
import { ToolResult, V0Model } from '../types/index.js';
import { logger, logApiCall } from '../utils/logger.js';
import { ErrorHandler, V0McpError, ErrorType } from '../utils/errors.js';

interface V0ChatFile {
  name?: string | null;
  lang?: string | null;
  source?: string | null;
}

interface V0ChatVersionFile {
  name?: string | null;
  lang?: string | null;
}

interface V0ChatResponse {
  id: string;
  webUrl?: string;
  apiUrl?: string;
  url?: string;
  text?: string;
  demo?: string;
  files?: V0ChatFile[];
  latestVersion?: {
    id?: string;
    status?: string;
    demoUrl?: string;
    files?: V0ChatVersionFile[];
  };
  messages?: Array<{ role: string; content: string }>;
  modelConfiguration?: { modelId?: string };
}

interface V0ChatRequest {
  message: string;
  modelConfiguration?: { modelId: string };
  attachments?: Array<{ url: string }>;
  responseMode?: 'sync' | 'experimental_stream';
}

export class V0Service {
  private apiKey: string;
  private baseUrl: string;
  private timeout: number;

  constructor() {
    this.apiKey = config.v0.apiKey;
    // Normalize base URL: strip trailing /v1 if present so we can append /v1/chats cleanly
    const raw = config.v0.baseUrl;
    this.baseUrl = raw.replace(/\/v1\/?$/, '').replace(/\/$/, '');
    this.timeout = config.v0.timeout;
  }

  /**
   * POST /v1/chats — create a new chat (one-shot generation).
   */
  private async createChat(body: V0ChatRequest): Promise<V0ChatResponse> {
    const url = `${this.baseUrl}/v1/chats`;
    const controller = new AbortController();
    const tid = setTimeout(() => controller.abort(), this.timeout);
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await resp.text();
      if (!resp.ok) {
        throw new V0McpError({
          type: ErrorType.API_ERROR,
          message: `v0 API ${resp.status}: ${text.slice(0, 500)}`,
          statusCode: resp.status,
          retryable: resp.status >= 500,
        });
      }
      return JSON.parse(text) as V0ChatResponse;
    } finally {
      clearTimeout(tid);
    }
  }

  /**
   * Extract the primary code content from a v0 chat response.
   * Strategy: prefer the largest typescriptreact/tsx file source; fall back
   * to any file with source; finally fall back to the assistant `text`.
   */
  private extractContent(resp: V0ChatResponse): string {
    const files = resp.files ?? [];
    const withSource = files.filter(f => (f.source ?? '').trim().length > 0);
    if (withSource.length > 0) {
      const tsx = withSource.filter(f => f.lang === 'typescriptreact');
      const pool = tsx.length > 0 ? tsx : withSource;
      pool.sort((a, b) => (b.source?.length ?? 0) - (a.source?.length ?? 0));
      const summary = (resp.text ?? '').trim();
      const main = pool[0]!;
      const header = main.name ? `// File: ${main.name}\n` : '';
      const body = main.source ?? '';
      if (summary) {
        return `${header}${body}\n\n/* --- v0 summary ---\n${summary}\n--- */`;
      }
      return `${header}${body}`;
    }
    return (resp.text ?? '').trim() || JSON.stringify(resp).slice(0, 2000);
  }

  /**
   * Generate UI component from text prompt
   */
  async generateUI(
    prompt: string,
    model: V0Model = config.v0.defaultModel,
    _stream: boolean = false,
    context?: string
  ): Promise<ToolResult> {
    const startTime = Date.now();

    try {
      logger.info('Starting UI generation', {
        model,
        hasContext: !!context,
        promptLength: prompt.length,
      });

      const message = context ? `Context: ${context}\n\nRequest: ${prompt}` : prompt;
      const resp = await this.createChat({
        message,
        modelConfiguration: { modelId: model },
      });

      const content = this.extractContent(resp);
      if (!content) {
        throw new Error('No content generated from v0 API');
      }

      const duration = Date.now() - startTime;
      // v0 Platform API doesn't return token counts in the same shape — log api call with 0s
      logApiCall('generateUI', model, 0, 0, duration);

      return {
        success: true,
        content: content.trim(),
        metadata: {
          model,
          context: resp.webUrl,
        },
      };
    } catch (error) {
      const mcpError = ErrorHandler.handleError(error, 'generateUI');
      return this.handleError(mcpError);
    }
  }

  /**
   * Generate UI from image. Uses the `attachments` field of /v1/chats.
   */
  async generateFromImage(
    imageUrl: string,
    model: V0Model = config.v0.defaultModel,
    prompt?: string
  ): Promise<ToolResult> {
    try {
      const message = prompt
        ? `${prompt}\n\nReference image is attached.`
        : 'Generate UI components matching the attached reference image. Use React with TypeScript and Tailwind CSS.';

      const resp = await this.createChat({
        message,
        modelConfiguration: { modelId: model },
        attachments: [{ url: imageUrl }],
      });

      const content = this.extractContent(resp);
      if (!content) {
        throw new Error('No content generated from v0 API');
      }
      return {
        success: true,
        content: content.trim(),
        metadata: { model, context: resp.webUrl },
      };
    } catch (error) {
      return this.handleError(error);
    }
  }

  /**
   * Chat completion with conversation context.
   *
   * The Platform API doesn't accept full message arrays in `POST /v1/chats`.
   * For follow-ups you'd POST to `/v1/chats/:id/messages`. For a one-shot
   * call here we collapse the conversation into a single user message,
   * prefixed with any system + prior turns as context.
   */
  async chatComplete(
    messages: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>,
    model: V0Model = config.v0.defaultModel,
    _stream: boolean = false
  ): Promise<ToolResult> {
    try {
      const last = messages[messages.length - 1];
      const prior = messages.slice(0, -1);
      const priorText = prior
        .map(m => `[${m.role.toUpperCase()}] ${m.content}`)
        .join('\n\n');
      const message = priorText
        ? `${priorText}\n\n[USER] ${last?.content ?? ''}`
        : last?.content ?? '';

      const resp = await this.createChat({
        message,
        modelConfiguration: { modelId: model },
      });
      const content = this.extractContent(resp);
      if (!content) {
        throw new Error('No content generated from v0 API');
      }
      return {
        success: true,
        content: content.trim(),
        metadata: { model, context: resp.webUrl },
      };
    } catch (error) {
      return this.handleError(error);
    }
  }

  /**
   * Handle API errors with enhanced error information
   */
  private handleError(error: V0McpError | unknown): ToolResult {
    let mcpError: V0McpError;

    if (error instanceof V0McpError) {
      mcpError = error;
    } else {
      mcpError = ErrorHandler.handleError(error, 'v0Service');
    }

    const userMessage = ErrorHandler.createUserMessage(mcpError);

    return {
      success: false,
      error: userMessage,
      metadata: {
        errorType: mcpError.type,
        statusCode: mcpError.statusCode,
        retryable: mcpError.retryable,
        context: mcpError.context,
      },
    };
  }
}
