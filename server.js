
import "dotenv/config";
import express from "express";

import healthRoutes from "./src/routes/health.routes.js";
import eventsRoutes from "./src/routes/events.routes.js";
import qrRoutes from "./src/routes/qr.routes.js";
import { getQrConfig } from "./src/config/qr.config.js";
import notFound from "./src/middleware/notFound.middleware.js";
import errorHandler from "./src/middleware/error.middleware.js";

const app = express();

const PORT = process.env.PORT || 3000;

// Fail fast at boot if QR_SIGNING_SECRET (or the rotation settings) are invalid.
getQrConfig();

app.use(express.json());

app.use("/api/v1/health", healthRoutes);
app.use("/api/v1/events", eventsRoutes);
// Mounted after the events router; it adds /events/:eventId/qr-sessions,
// /qr-sessions/... and /attendance/scan under /api/v1.
app.use("/api/v1", qrRoutes);

app.use(notFound);

app.use(errorHandler);

app.listen(PORT, () => {
    console.log(`Nimbus backend running on port ${PORT}`);
});
