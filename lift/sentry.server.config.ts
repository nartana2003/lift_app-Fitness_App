import * as Sentry from "@sentry/nextjs";
import { monitoringOptions } from "@/lib/monitoring/options";

// Off until NEXT_PUBLIC_SENTRY_DSN is set.
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN?.trim();
if (dsn) Sentry.init({ ...monitoringOptions(dsn), includeServerName: false, enableOpenTelemetrySetup: false, enableRuntimeChannelInjection: false });
