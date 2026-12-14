/**
 * Scanner vocabularies that `facts.json` uses, as exported by `@dataparade/scanner` at
 * 4a8fe41f78ea00f5ab048467e288769555d9195d (the scanner CLI 0.2.0 ships with). The scanner this
 * branch locks does not export them yet; import them from the scanner instead once it does.
 */
export const FLOW_RELATIONSHIPS = [
  "invokes",
  "queries",
  "publishes",
  "consumes",
  "interacts",
  "authenticates_via",
  "exposes",
  "uses_in_process",
  "depends_on",
  "provisions",
] as const;

export const FLOW_PROTOCOLS = [
  "rest",
  "graphql",
  "grpc",
  "soap",
  "json_rpc",
  "mcp",
  "sql",
  "mongodb_wire",
  "redis",
  "kafka",
  "amqp",
  "mqtt",
  "smtp",
  "oauth_oidc",
  "otlp",
  "vendor_sdk",
  "unknown",
] as const;

export const FLOW_TRANSPORTS = ["https", "http", "websocket", "http2", "tcp_tls", "tcp", "stdio", "in_process", "unknown"] as const;

export const HUMAN_INTERACTION_CHANNELS = [
  "web_gui",
  "mobile_app",
  "desktop_app",
  "cli",
  "mcp",
  "api_direct",
  "email",
  "unknown",
] as const;

export const BOUNDARY_KINDS = ["system", "browser", "service", "worker", "data_store", "third_party", "external_actor", "other"] as const;

export const INSIDE_EVIDENCE_KINDS = ["file_path", "section", "package", "deployment", "component"] as const;

/** Stands in for the project name in the stable key of the root Application component. */
export const PROJECT_NAME_KEY_TOKEN = "<project>";
