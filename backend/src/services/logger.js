function redactString(text) {

    let result = String(text);

    if (process.env.GITHUB_TOKEN) {
        result = result.split(process.env.GITHUB_TOKEN).join("[REDACTED]");
    }

    result = result
        .replace(/github_pat_[A-Za-z0-9_]+/g, "[REDACTED]")
        .replace(/gh[pousr]_[A-Za-z0-9_]+/g, "[REDACTED]")
        .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1[REDACTED]");

    return result;
}


function sanitizeContext(value, depth = 0) {

    if (value === null || value === undefined) {
        return value;
    }

    if (typeof value === "string") {
        return redactString(value);
    }

    if (typeof value === "number" || typeof value === "boolean") {
        return value;
    }

    if (value instanceof Error) {
        return {
            message: redactString(value.message || String(value)),
            status: value.status ?? undefined,
            code: value.code ?? undefined
        };
    }

    if (depth >= 3) {
        return "[Object]";
    }

    if (Array.isArray(value)) {
        return value.map(item => sanitizeContext(item, depth + 1));
    }

    if (typeof value === "object") {
        const sensitiveKeys = new Set([
            "authorization",
            "token",
            "githubtoken",
            "accesstoken",
            "refreshtoken",
            "clientsecret",
            "privatekey",
            "password",
            "secret",
            "apikey"
        ]);

        const clean = {};

        for (const [key, val] of Object.entries(value)) {
            const normalizedKey = key.toLowerCase().replace(/[_-]/g, "");
            if (sensitiveKeys.has(normalizedKey)) {
                clean[key] = "[REDACTED]";
            } else {
                clean[key] = sanitizeContext(val, depth + 1);
            }
        }

        return clean;
    }

    return redactString(String(value));
}


function formatLine(level, scope, message, context) {

    const timestamp = new Date().toISOString();
    const safeScope = scope ? `[${scope}]` : "[app]";
    const safeMessage = redactString(message);

    let line = `[${timestamp}] [${level}] ${safeScope} ${safeMessage}`;

    if (
        context &&
        typeof context === "object" &&
        Object.keys(context).length > 0
    ) {
        try {
            line += ` ${JSON.stringify(sanitizeContext(context))}`;
        } catch {
            // Ignore unserializable context
        }
    }

    return line;
}


function info(scope, message, context) {
    console.log(formatLine("INFO", scope, message, context));
}


function warn(scope, message, context) {
    console.warn(formatLine("WARN", scope, message, context));
}


function error(scope, message, context) {
    console.error(formatLine("ERROR", scope, message, context));
}


module.exports = {
    info,
    warn,
    error,
    redactString,
    sanitizeContext
};
