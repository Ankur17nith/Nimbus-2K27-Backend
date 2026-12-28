
import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";

import healthRoutes from "./src/routes/health.routes.js";
import authRoutes from "./src/routes/auth.routes.js";
import eventsRoutes from "./src/routes/events.routes.js";
import qrRoutes from "./src/routes/qr.routes.js";
import profileRoutes from "./src/modules/profile/profile.routes.js";
import leaderboardRoutes from "./src/routes/leaderboard.routes.js";
import pointsRoutes from "./src/routes/points.routes.js";
import feedbackRoutes from "./src/routes/feedback.routes.js";
import adminUsersRoutes from "./src/routes/adminUsers.routes.js";
import { getAuthConfig } from "./src/config/auth.config.js";
import { getQrConfig } from "./src/config/qr.config.js";
import {
    createCorsMiddleware,
    requestLogger,
    securityHeaders,
} from "./src/middleware/security.middleware.js";
import rejectNullCharacters from "./src/middleware/nullChar.middleware.js";
import { assertMailConfig, checkMailServer } from "./src/utils/mailer.js";
import { prisma } from "./src/lib/prisma.js";
import { startCleanup } from "./src/jobs/cleanup.js";
import notFound from "./src/middleware/notFound.middleware.js";
import errorHandler from "./src/middleware/error.middleware.js";

const app = express();

const PORT = process.env.PORT || 3000;

// Fail fast at boot if QR_SIGNING_SECRET or production auth config are invalid.
getQrConfig();
const authConfig = getAuthConfig();
assertMailConfig();

app.disable("x-powered-by");
if (process.env.TRUST_PROXY === "true" || process.env.TRUST_PROXY === "1") {
    app.set("trust proxy", 1);
}

app.use(securityHeaders);
app.use(createCorsMiddleware());
app.use(requestLogger);
app.use(express.json({ limit: "64kb" }));
app.use(rejectNullCharacters);

app.use("/api/v1/health", healthRoutes);
app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/events", eventsRoutes);
// Mounted after the events router; it adds /events/:eventId/qr-sessions,
// /qr-sessions/... and /attendance/scan under /api/v1.
app.use("/api/v1", qrRoutes);
app.use("/api/v1/profile", profileRoutes);
app.use("/api/v1/leaderboards", leaderboardRoutes);
app.use("/api/v1/points", pointsRoutes);
app.use("/api/v1/feedback", feedbackRoutes);
app.use("/api/v1/admin/users", adminUsersRoutes);

app.use(notFound);

app.use(errorHandler);

const isMain =
    process.argv[1] &&
    path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
    const server = app.listen(PORT, () => {
        console.log(`Nimbus backend running on port ${PORT}`);
        checkMailServer();
        if (authConfig.isProd && authConfig.reservedEmails.length === 0) {
            console.warn("ADMIN_EMAIL is not set, so anyone may sign up with the admin address");
        }
        startCleanup();
    });

    // A client that sends its request too slowly must not hold a connection. Idle
    // connections stay open longer than that, because the proxy uses them again.
    server.headersTimeout = 15_000;
    server.requestTimeout = 30_000;
    server.keepAliveTimeout = 65_000;

    // Finish running requests before a deploy or "docker compose stop" ends the process.
    for (const signal of ["SIGTERM", "SIGINT"]) {
        process.once(signal, () => {
            server.close(async () => {
                await prisma.$disconnect();
                process.exit(0);
            });
            setTimeout(() => process.exit(1), 8000).unref();
        });
    }
}

export default app;
