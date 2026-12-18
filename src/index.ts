import { loadConfig } from "./config";
import { createLogger, newRequestId } from "./obs/log";

const config = loadConfig();
const logger = createLogger({ level: config.logLevel });

logger.info("shared-agent-brain initialized", {
  requestId: newRequestId(),
  dbPath: config.dbPath,
  port: config.port,
  embeddingsEnabled: config.enableEmbeddings,
});
