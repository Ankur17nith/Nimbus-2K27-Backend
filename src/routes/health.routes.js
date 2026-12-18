
import express from "express";

const router = express.Router();

router.get("/", (req, res) => {
    res.status(200).json({
        success: true,
        message: "Nimbus backend is healthy!",
        timestamp: new Date()
    });
});

export default router;
