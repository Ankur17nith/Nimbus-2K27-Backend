
const errorHandler = (err, req, res, next) => {
    const isInvalidJson =
        err instanceof SyntaxError && err.status === 400 && "body" in err;
    const statusCode = isInvalidJson ? 400 : err.statusCode || 500;
    const message = isInvalidJson
        ? "Invalid JSON payload"
        : err.statusCode
            ? err.message
            : "Internal Server Error";

    if (statusCode >= 500) {
        console.error(err.stack);
    }

    const payload = {
        success: false,
        ...(err.statusCode && typeof err.code === "string" ? { code: err.code } : {}),
        message,
    };

    if (Array.isArray(err.errors) && err.errors.length > 0) {
        payload.errors = err.errors;
    }

    res.status(statusCode).json(payload);
};

export default errorHandler;
