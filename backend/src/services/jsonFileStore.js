const fs = require("fs");
const path = require("path");
const logger = require("./logger");

const writeQueues = new Map();


function ensureDirForFile(filePath) {

    const dir = path.dirname(filePath);

    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
}


function readJsonArray(filePath, options = {}) {

    ensureDirForFile(filePath);

    if (!fs.existsSync(filePath)) {
        return [];
    }

    try {
        const content = fs.readFileSync(filePath, "utf8");

        if (!content.trim()) {
            return [];
        }

        const data = JSON.parse(content);

        if (Array.isArray(data)) {
            return data;
        }

        if (
            options.fallbackKey &&
            data &&
            Array.isArray(data[options.fallbackKey])
        ) {
            return data[options.fallbackKey];
        }

        throw new Error(
            `Expected JSON array in ${path.basename(filePath)}`
        );

    } catch (error) {
        logger.error("json-store", "Failed to read JSON file", {
            file: path.basename(filePath),
            error: error.message
        });

        throw error;
    }
}


function createTempPath(filePath) {

    const unique =
        `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`;

    return `${filePath}.${unique}.tmp`;
}


function replaceFileSafely(tempPath, filePath) {

    const maxAttempts = 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            fs.renameSync(tempPath, filePath);
            return;
        } catch (renameError) {
            const isTransientLock =
                renameError.code === "EPERM" ||
                renameError.code === "EACCES" ||
                renameError.code === "EBUSY";

            if (!isTransientLock || attempt === maxAttempts) {
                throw renameError;
            }
        }
    }
}


function writeJsonSafe(filePath, data) {

    ensureDirForFile(filePath);

    let content;

    try {
        content = JSON.stringify(data, null, 2);
    } catch (error) {
        logger.error("json-store", "Failed to serialize JSON data", {
            file: path.basename(filePath),
            error: error.message
        });
        throw error;
    }

    const tempPath = createTempPath(filePath);

    try {
        fs.writeFileSync(tempPath, content, "utf8");
        replaceFileSafely(tempPath, filePath);
    } catch (error) {
        logger.error("json-store", "Failed to write JSON file safely", {
            file: path.basename(filePath),
            error: error.message,
            code: error.code
        });
        throw error;
    } finally {
        if (fs.existsSync(tempPath)) {
            try {
                fs.unlinkSync(tempPath);
            } catch {
                // Ignore temp cleanup failure
            }
        }
    }
}


function enqueueJsonWrite(filePath, taskFn) {

    const key = path.resolve(filePath);
    const previous = writeQueues.get(key) || Promise.resolve();

    const next = previous
        .catch(() => {})
        .then(() => taskFn());

    const tracked = next.finally(() => {
        if (writeQueues.get(key) === tracked) {
            writeQueues.delete(key);
        }
    });

    writeQueues.set(key, tracked);

    return next;
}


module.exports = {
    ensureDirForFile,
    readJsonArray,
    writeJsonSafe,
    enqueueJsonWrite
};
