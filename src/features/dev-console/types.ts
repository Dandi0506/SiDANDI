// Kontrak tipe data terpusat untuk modul Developer Console.

export type DevTab =
  | 'overview'
  | 'diagnostics'
  | 'observability'
  | 'infrastructure'
  | 'security'
  | 'ai-lab'
  | 'devtools'

export interface ComponentStatus {
  status: 'healthy' | 'degraded' | 'down' | 'unconfigured'
  provider?: string
  latencyMs?: number | null
  detail?: string
  error?: string
  built?: boolean
  bootState?: string
  uptimeSeconds?: number
  engine?: string
  version?: string
  queueLength?: number
  maxQueue?: number
  online?: boolean
  model?: string
  hasModel?: boolean
  modelCount?: number
  hasObjects?: boolean
  pool?: { totalCount: number; idleCount: number; waitingCount: number } | null
}

export interface OverviewResponse {
  ok: boolean
  cached: boolean
  generatedAt: string
  overallStatus: 'healthy' | 'degraded' | 'down'
  service: {
    name: string
    appVersion: string
    gitCommit: string
    environment: string
    nodeVersion: string
    platform: string
    uptimeSeconds: number
  }
  resources: {
    memoryMb: { rss: number; heapUsed: number; heapTotal: number; external: number }
    eventLoopLagMs: number
    cpuCount: number
    loadAvg: number[] | null
  }
  components: {
    frontend: ComponentStatus
    backend: ComponentStatus
    database: ComponentStatus
    storage: ComponentStatus
    pdf: ComponentStatus
    ai: ComponentStatus
  }
  sessionsSummary: {
    inMemorySessions: number
    onlineUsers: number
    activeLoginLockouts: number
  }
}

export interface DiagnosticCheck {
  id: string
  category: string
  name: string
  status: 'pass' | 'warn' | 'fail' | 'skip'
  detail: string
}

export interface DiagnosticsResponse {
  ok: boolean
  generatedAt: string
  summary: {
    total: number
    pass: number
    warn: number
    fail: number
    skip: number
    durationMs: number
  }
  checks: DiagnosticCheck[]
}

export interface DeploymentItem {
  id: string
  startedAt: string
  appVersion: string
  nodeVersion: string
  gitCommit: string
  environment: string
  status: string
}

export interface DevAuditItem {
  id: string
  createdAt: string
  actor: string
  action: string
  target: string
  reason: string
  riskLevel: 'low' | 'medium' | 'high' | 'critical'
  meta: Record<string, unknown>
  ipHash: string
}

export interface ObservabilityData {
  generatedAt: string
  logs: Array<{ id: string; timestamp: string; level: string; source: string; message: string }>
  errors: Array<{
    fingerprint: string
    source: string
    message: string
    context: string
    count: number
    lastSeenAt: string
  }>
  profiler: Array<{
    method: string
    route: string
    count: number
    errorCount: number
    avgMs: number
    p50Ms: number
    p95Ms: number
    maxMs: number
    lastStatus: number
  }>
  pdfQueue: {
    engine: string
    activeOrQueued: number
    maxQueue: number
    completed: number
    failed: number
    lastDurationMs: number | null
    lastError: string | null
  }
  backgroundTasks: Array<{
    name: string
    intervalMs: number
    status: string
    runCount: number
    lastRunAt: string
    detail: string
  }>
}

export interface InfraData {
  generatedAt: string
  postgres: {
    status: string
    detail?: string
    error?: string
    databaseBytes?: number
    connections?: { total_conns: number; active_conns: number; idle_conns: number }
    tables?: Array<{ name: string; approxRows: number; seqScans: number; idxScans: number; totalBytes: number }>
  }
  storage: {
    status: string
    detail?: string
    error?: string
    prefixes: Array<{ prefix: string; objectCount: number; totalBytes: number; truncated: boolean }>
  }
  cache: {
    inMemory: { sessions: number; onlineUsers: number; loginLockouts: number; aiRateLimits: number }
    externalRedis: { status: string; detail: string }
  }
  env: {
    publicVars: Array<{ key: string; configured: boolean; value: string }>
    secretFlags: Array<{ key: string; configured: boolean; status: string }>
  }
  webhooks: { status: string; detail: string }
  apiCatalog: Array<{ method: string; path: string; auth: string; plane: string; description: string }>
}

export interface DevToolsData {
  generatedAt: string
  featureFlags: {
    source: string
    items: Array<{ key: string; enabled: boolean; description: string; scope: string; updatedAt: string; updatedBy: string }>
  }
  migrations: {
    status: string
    detail?: string
    items: Array<{ file: string; applied: boolean | null; appliedAt: string | null }>
  }
  runtime: {
    appVersion: string
    nodeVersion: string
    platform: string
    pdfEngine: string
    pdfVersion: string
    dependencies: Array<{ name: string; version: string }>
  }
  schedulers: Array<{ name: string; intervalMs: number; status: string; runCount: number; lastRunAt: string; detail: string }>
  releaseNotes: Array<{ version: string; title: string; summary: string }>
}

export interface SecurityData {
  generatedAt: string
  securityEvents: Array<{
    id: string
    timestamp: string
    type: string
    actor: string
    pathname: string
    statusCode: number
    ipHash: string
    detail: string
  }>
  sessions: {
    source: string
    items: Array<{
      sessionRef: string
      username: string
      role: string
      clientType: string
      expiresAt: string
      isCurrentSession: boolean
    }>
  }
  jit: {
    status: string
    detail?: string
    items: Array<{
      id: string
      username: string
      companyCode: string
      requestedMinutes: number
      status: string
      isActiveNow: boolean
      elevatedUntil: string | null
    }>
  }
  activityLogs: {
    source: string
    items: Array<{ id: string; timestamp: string; actor: string; role: string; companyId: string; category: string; action: string; detail: string }>
  }
}

export interface SimResult {
  computedRole: { baseRole: string; effectiveRole: string; isElevated: boolean }
  matrix: Array<{ capability: string; allowed: boolean; reason: string }>
}

export interface AiLabData {
  generatedAt: string
  registry: {
    activeProvider: string
    activeModel: string
    configured: boolean
    endpointHost: string
    supportedProviders: Array<{ id: string; label: string; envVars: string[] }>
  }
  ragInspector: { status: string; detail: string }
  metrics: {
    totalCalls: number
    avgLatencyMs: number
    totalPromptTokens: number
    totalCompletionTokens: number
    errorCount: number
  }
  traces: {
    source: string
    items: Array<{
      id: string
      createdAt: string
      mode: string
      model: string
      promptTokens: number
      completionTokens: number
      latencyMs: number
      hasAction: boolean
      status: string
    }>
  }
  regressionCases: Array<{ id: string; name: string; mode: string; prompt: string }>
}

export interface RegressionResult {
  provider: string
  model: string
  summary: { total: number; pass: number; fail: number }
  results: Array<{ id: string; name: string; passed: boolean; latencyMs: number; reason: string; preview: string }>
}

export interface PlaygroundResult {
  provider: string
  model: string
  reply: string
  latencyMs: number
  usage: { promptTokens: number; completionTokens: number }
}

export interface OpsData {
  generatedAt: string
  maintenance: { enabled: boolean; message: string; updatedAt: string | null; updatedBy: string }
  storageCleanup: { scope: string; tmpDirName: string; candidateCount: number; totalBytes: number }
  backupRecovery: {
    database: { provider: string; status: string; detail: string }
    objectStorage: { provider: string; status: string; detail: string }
  }
}
