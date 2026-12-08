import axios, { AxiosError, AxiosInstance, InternalAxiosRequestConfig } from 'axios';
import { getConfig } from '../utils/config';

export interface Agent {
  agent_id: string;
  hostname: string;
  plat?: string;
  version?: string;
  client_name?: string;
  site_name?: string;
  status?: string;
}

export interface ScriptHeader {
  id: number;
  name: string;
  description: string;
  shell: string;
  category: string;
  script_type: string;
  args: string[];
  env_vars: string[];
  default_timeout: number;
  run_as_user: boolean;
  syntax: string;
  favorite: boolean;
  hidden: boolean;
  supported_platforms: string[];
}

export interface ScriptDownload {
  code: string;
  filename: string;
}

export interface ScriptPayload {
  name: string;
  description: string;
  shell: string;
  category: string;
  script_body: string;
  args: string[];
  env_vars: string[];
  default_timeout: number;
  run_as_user: boolean;
  syntax: string;
  favorite: boolean;
  hidden: boolean;
  supported_platforms: string[];
}

export interface SnippetHeader {
  id: number;
  name: string;
  code: string;
}

export interface TestResult {
  stdout: string;
  stderr: string;
  returncode: number;
  execution_time: number;
}

export type ReportTemplateType = 'markdown' | 'html' | 'plaintext';

export interface ReportTemplate {
  id: number;
  name: string;
  template_md: string;
  template_css: string;
  template_html: number | null;
  type: ReportTemplateType;
  template_variables: string;
  depends_on: string[];
  created_by?: string;
  created_time?: string;
  modified_by?: string;
  modified_time?: string;
}

export interface ReportPayload {
  name: string;
  template_md: string;
  template_css: string;
  type: ReportTemplateType;
  template_variables: string;
  depends_on: string[];
  template_html?: number | null;
}

// Only requests that are safe to repeat are retried; a repeated POST could create a duplicate
const RETRY_METHODS = new Set(['get', 'put', 'delete', 'head']);
const RETRY_STATUS = new Set([429, 502, 503, 504]);
const RETRY_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'EPIPE', 'EAI_AGAIN']);

function shouldRetry(method: string | undefined, status: number | undefined, code: string | undefined): boolean {
  if (!RETRY_METHODS.has((method || 'get').toLowerCase())) return false;
  return status !== undefined ? RETRY_STATUS.has(status) : RETRY_CODES.has(code ?? '');
}

function retryDelay(retryAfter: string | undefined, attempt: number): number {
  const seconds = Number(retryAfter);
  if (retryAfter && Number.isFinite(seconds)) return Math.min(seconds * 1000, 30000);
  return TrmmApi.retryBaseMs * 2 ** (attempt - 1);
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export class TrmmApi {
  static maxRetries = 3;
  static retryBaseMs = 500;

  readonly apiUrl: string;
  private client: AxiosInstance;

  constructor(apiUrl: string, apiKey: string) {
    this.apiUrl = apiUrl;
    this.client = axios.create({
      baseURL: apiUrl,
      headers: {
        'X-API-KEY': apiKey,
        'Content-Type': 'application/json',
      },
      timeout: 30000,
    });

    try {
      this.client.interceptors.response.use(
        (response) => {
          if (getConfig().verboseLogging) {
            const { method, url } = response.config;
            console.log(`[trmm] ${(method || 'GET').toUpperCase()} ${url} → ${response.status}`);
          }
          return response;
        },
        async (error) => {
          const config = error.config as (InternalAxiosRequestConfig & { _retries?: number }) | undefined;
          const status: number | undefined = error.response?.status;
          if (getConfig().verboseLogging) {
            console.log(`[trmm] ${(config?.method || 'GET').toUpperCase()} ${config?.url} → ${status || 'ERR'}`);
          }
          if (config && shouldRetry(config.method, status, error.code) && (config._retries ?? 0) < TrmmApi.maxRetries) {
            config._retries = (config._retries ?? 0) + 1;
            await sleep(retryDelay(error.response?.headers?.['retry-after'], config._retries));
            return this.client.request(config);
          }
          if (status === 401 || status === 403) {
            error.message = `Authentication failed (HTTP ${status}) for ${config?.url ?? 'request'}: check trmm.apiKey and that the key's user has permission`;
          } else if (status && error.response?.data) {
            // Django REST puts the reason in the body ({"name": ["... already exists."]})
            const detail = typeof error.response.data === 'string' ? error.response.data : JSON.stringify(error.response.data);
            error.message = `${error.message}: ${detail.slice(0, 300)}`;
          }
          return Promise.reject(error);
        }
      );
    } catch {
      // ignored when axios is mocked in tests
    }
  }

  async fetchAgents(): Promise<Agent[]> {
    const response = await this.client.get('/agents/');
    const data = response.data;
    if (data === null || data === undefined) {
      throw new Error('fetchAgents: API returned null/undefined');
    }
    let list: unknown[];
    if (Array.isArray(data)) {
      list = data;
    } else if (data?.data && Array.isArray(data.data)) {
      list = data.data;
    } else if (data?.results && Array.isArray(data.results)) {
      list = data.results;
    } else if (data?.agents && Array.isArray(data.agents)) {
      list = data.agents;
    } else {
      const dataType = typeof data;
      const dataKeys = data && typeof data === 'object' ? Object.keys(data).join(', ') : 'none';
      throw new Error(
        `fetchAgents: unexpected response format. Type: ${dataType}, Keys: ${dataKeys}, Status: ${response.status}`
      );
    }
    return list.filter((a): a is Agent => a != null && typeof a === 'object');
  }

  async fetchScripts(): Promise<ScriptHeader[]> {
    const response = await this.client.get('/scripts/', {
      params: { showHiddenScripts: true },
    });
    const data = response.data;
    if (data === null || data === undefined) {
      throw new Error(`fetchScripts: API returned ${data === null ? 'null' : 'undefined'}. Status: ${response.status}`);
    }
    let list: unknown[];
    if (Array.isArray(data)) {
      list = data;
    } else if (data?.data && Array.isArray(data.data)) {
      list = data.data;
    } else if (data?.results && Array.isArray(data.results)) {
      list = data.results;
    } else if (data?.scripts && Array.isArray(data.scripts)) {
      list = data.scripts;
    } else {
      const dataType = typeof data;
      const dataKeys = data && typeof data === 'object' ? Object.keys(data).join(', ') : 'none';
      throw new Error(
        `fetchScripts: unexpected response format. Type: ${dataType}, Keys: ${dataKeys}, Status: ${response.status}`
      );
    }
    return list.filter((s): s is ScriptHeader => (s as Record<string, unknown>)?.script_type === 'userdefined');
  }

  async fetchSnippets(): Promise<SnippetHeader[]> {
    const response = await this.client.get('/scripts/snippets/');
    const data = response.data;
    if (data === null || data === undefined) {
      throw new Error('fetchSnippets: API returned null/undefined');
    }
    if (!Array.isArray(data)) {
      const dataType = typeof data;
      const dataKeys = data && typeof data === 'object' ? Object.keys(data).join(', ') : 'none';
      throw new Error(`fetchSnippets: unexpected format. Type: ${dataType}, Keys: ${dataKeys}`);
    }
    return data;
  }

  async downloadScript(id: number): Promise<ScriptDownload> {
    const response = await this.client.get(`/scripts/${id}/download/`, {
      params: { with_snippets: false },
    });
    const data = response.data;
    if (!data || (typeof data.code !== 'string' && typeof data.script_body !== 'string')) {
      const snippet = JSON.stringify(data).slice(0, 300);
      throw new Error(`downloadScript #${id}: unexpected format. Response: ${snippet}`);
    }
    return {
      code: data.code || data.script_body || '',
      filename: data.filename || `${id}`,
    };
  }

  async createScript(payload: ScriptPayload): Promise<{ id: number }> {
    await this.client.post('/scripts/', payload);
    const scripts = await this.fetchScripts();
    const matches = scripts.filter(s => s.name === payload.name && s.shell === payload.shell);
    if (matches.length > 0) {
      const match = matches.reduce((a, b) => a.id > b.id ? a : b);
      return { id: match.id };
    }
    throw new Error(`createScript: script "${payload.name}" was created but not found in scripts list`);
  }

  async updateScript(id: number, payload: Partial<ScriptPayload>): Promise<void> {
    await this.client.put(`/scripts/${id}/`, payload);
  }

  async deleteScript(id: number): Promise<void> {
    await this.client.delete(`/scripts/${id}/`);
  }

  async testOnServer(payload: {
    code: string;
    timeout: number;
    args: string[];
    shell: string;
    run_as_user: boolean;
    env_vars: string[];
  }): Promise<TestResult> {
    let data;
    try {
      ({ data } = await this.client.post('/core/serverscript/test/', payload));
    } catch (e: unknown) {
      // The route is only registered when server scripts are allowed (not hosted/demo, not disabled)
      if (e instanceof AxiosError && e.response?.status === 404) {
        throw new Error('Server scripts are not available on this TRMM server (TRMM_DISABLE_SERVER_SCRIPTS, hosted or demo instance)');
      }
      throw e;
    }
    return {
      stdout: data.stdout || '',
      stderr: data.stderr || '',
      returncode: data.returncode ?? data.retcode ?? -1,
      execution_time: data.execution_time || 0,
    };
  }

  async testOnAgent(agentId: string, payload: {
    code: string;
    timeout: number;
    args: string[];
    shell: string;
    run_as_user: boolean;
    env_vars: string[];
  }): Promise<TestResult> {
    const { data } = await this.client.post(`/scripts/${agentId}/test/`, payload);
    return {
      stdout: data.stdout || '',
      stderr: data.stderr || '',
      returncode: data.returncode ?? data.retcode ?? -1,
      execution_time: data.execution_time || 0,
    };
  }

  async runScriptOnAgent(agentId: string, payload: {
    script: number;
    args: string[];
    output: string;
    run_as_user: boolean;
    env_vars: string[];
    timeout: number;
  }): Promise<unknown> {
    const { data } = await this.client.post(`/agents/${agentId}/runscript/`, payload);
    return data;
  }

  // Snippet endpoints
  async createSnippet(payload: { name: string; code: string }): Promise<{ id: number }> {
    const { data } = await this.client.post('/scripts/snippets/', payload);
    if (data && typeof data.id === 'number') return { id: data.id };
    // The API answers with a message, not the new object
    const matches = (await this.fetchSnippets()).filter(s => s.name === payload.name);
    if (matches.length > 0) return { id: matches.reduce((a, b) => (a.id > b.id ? a : b)).id };
    throw new Error(`createSnippet: snippet "${payload.name}" was created but not found in snippets list`);
  }

  async updateSnippet(id: number, payload: { name: string; code: string }): Promise<void> {
    await this.client.put(`/scripts/snippets/${id}/`, payload);
  }

  async deleteSnippet(id: number): Promise<void> {
    await this.client.delete(`/scripts/snippets/${id}/`);
  }

  async fetchReportTemplates(): Promise<ReportTemplate[]> {
    const { data } = await this.client.get('/reporting/templates/');
    return Array.isArray(data) ? data : [];
  }

  async getReportTemplate(id: number): Promise<ReportTemplate> {
    const { data } = await this.client.get(`/reporting/templates/${id}/`);
    return data;
  }

  async createReportTemplate(payload: ReportPayload): Promise<ReportTemplate> {
    const { data } = await this.client.post('/reporting/templates/', payload);
    return data;
  }

  async updateReportTemplate(id: number, payload: Partial<ReportPayload>): Promise<ReportTemplate> {
    const { data } = await this.client.put(`/reporting/templates/${id}/`, payload);
    return data;
  }

  async deleteReportTemplate(id: number): Promise<void> {
    await this.client.delete(`/reporting/templates/${id}/`);
  }
}
