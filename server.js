
import "dotenv/config";
import express from "express";

import healthRoutes from "./src/routes/health.routes.js";
import eventsRoutes from "./src/routes/events.routes.js";
import notFound from "./src/middleware/notFound.middleware.js";
import errorHandler from "./src/middleware/error.middleware.js";

const app = express();

const PORT = process.env.PORT || 3000;

app.use(express.json());

app.use("/api/v1/health", healthRoutes);
app.use("/api/v1/events", eventsRoutes);

app.use(notFound);

app.use(errorHandler);

app.listen(PORT, () => {
    console.log(`Nimbus backend running on port ${PORT}`);
});
