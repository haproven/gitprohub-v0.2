require("dotenv").config();

const express = require("express");
const cors = require("cors");
const path = require("path");
const fs = require("fs");

const {
    getProjects,
    getPaginatedProjects,
    getProjectFromIndex,
    getIndexStats,
    saveProject
} = require("./services/projectIndexService");

const {
    getProject
} = require("./services/projectService");

const {
    getUserRepositories,
    isValidUsername,
    isValidRepositoryPath
} = require("./services/githubService");

const {
    registerKnownAccount
} = require("./services/discoveryService");

const {
    runAutoDiscovery,
    startAutoDiscovery,
    getAutoDiscoveryStatus
} = require("./services/autoDiscoveryService");

const logger = require("./services/logger");

const app = express();

const PORT =
    Number(process.env.PORT) || 3000;

const DISCOVERY_INTERVAL =
    30 * 60 * 1000;

const SERVER_START_TIME =
    new Date();

app.disable("x-powered-by");

app.use(cors());

app.use(
    express.json()
);

const PUBLIC_DIR = path.resolve(__dirname, "../../public");

if (fs.existsSync(PUBLIC_DIR)) {
    app.use(
        express.static(PUBLIC_DIR, { index: false })
    );
}

app.use(
    (req, res, next) => {

        res.setHeader(
            "Cache-Control",
            "no-store, no-cache, must-revalidate, proxy-revalidate"
        );

        res.setHeader(
            "Pragma",
            "no-cache"
        );

        res.setHeader(
            "Expires",
            "0"
        );

        next();
    }
);

app.get(
    "/",
    (req, res) => {

        try {

            const discoveryStatus =
                getAutoDiscoveryStatus();

            res.json({

                success: true,

                name:
                    "GitProHub API",

                message:
                    "GitProHub is running",

                server: {

                    port:
                        PORT,

                    startedAt:
                        SERVER_START_TIME.toISOString(),

                    uptime:
                        process.uptime()
                },

                discovery: {

                    running:
                        discoveryStatus.running,

                    scheduled:
                        discoveryStatus.scheduled,

                    interval:
                        discoveryStatus.interval,

                    intervalMs:
                        discoveryStatus.intervalMs,

                    timerActive:
                        discoveryStatus.timerActive
                },

                endpoints: [

                    "/api/projects",

                    "/api/projects/stats",

                    "/api/project/:username/:repo",

                    "/api/github/:username",

                    "/api/discovery/run",

                    "/api/discovery/status"
                ]
            });

        } catch (error) {

            logger.error("api", "API status error", {
                route: "GET /",
                error: error.message
            });

            res.status(500).json({

                success: false,

                name:
                    "GitProHub API",

                message:
                    "Unable to get API status",

                error:
                    error.message
            });
        }
    }
);

function parsePositiveIntegerParam(value) {

    if (typeof value !== "string") {
        return null;
    }

    const trimmed = value.trim();

    if (!/^[1-9]\d*$/.test(trimmed)) {
        return null;
    }

    const parsed = Number(trimmed);

    if (!Number.isSafeInteger(parsed) || parsed < 1) {
        return null;
    }

    return parsed;
}

app.get(
    "/api/projects",
    (req, res) => {

        try {

            const hasPage =
                req.query.page !== undefined;

            const hasLimit =
                req.query.limit !== undefined;

            if (!hasPage && !hasLimit) {

                const projects =
                    getProjects();

                return res.json({

                    success: true,

                    total:
                        projects.length,

                    projects
                });
            }

            const page =
                hasPage
                    ? parsePositiveIntegerParam(req.query.page)
                    : 1;

            const limit =
                hasLimit
                    ? parsePositiveIntegerParam(req.query.limit)
                    : 20;

            if (page === null || limit === null) {

                return res.status(400).json({

                    success: false,

                    message:
                        "Query parameters 'page' and 'limit' must be positive integers"
                });
            }

            const result =
                getPaginatedProjects({
                    page,
                    limit
                });

            return res.json({

                success: true,

                total:
                    result.total,

                projects:
                    result.projects,

                pagination:
                    result.pagination
            });

        } catch (error) {

            logger.error("api", "Failed to load projects", {
                route: "GET /api/projects",
                error: error.message
            });

            res.status(500).json({

                success: false,

                total: 0,

                projects: [],

                error:
                    error.message
            });
        }
    }
);

app.get(
    "/api/projects/stats",
    (req, res) => {

        try {

            const stats =
                getIndexStats();

            res.json({

                success: true,

                ...stats
            });

        } catch (error) {

            logger.error("api", "Failed to load project stats", {
                route: "GET /api/projects/stats",
                error: error.message
            });

            res.status(500).json({

                success: false,

                error:
                    error.message
            });
        }
    }
);

app.get(
    "/api/project/:username/:repo",
    async (req, res) => {

        const {
            username,
            repo
        } = req.params;

        if (!isValidRepositoryPath(username, repo)) {

            return res.status(400).json({

                success: false,

                message:
                    "A valid GitHub username and repository name are required"
            });
        }

        try {

            const indexed =
                getProjectFromIndex(
                    username,
                    repo
                );

            if (indexed) {

                registerKnownAccount(
                    username
                );

                return res.json({

                    success: true,

                    project:
                        indexed
                });
            }

            const project =
                await getProject(
                    username,
                    repo
                );

            if (!project) {

                return res.status(404).json({

                    success: false,

                    message:
                        "GitProHub project not found"
                });
            }

            registerKnownAccount(
                username
            );

            await saveProject(
                project
            );

            res.json({

                success: true,

                project
            });

        } catch (error) {

            logger.error("api", "Failed to get project", {
                route: "GET /api/project/:username/:repo",
                username,
                repo,
                status: error.status,
                error: error.message
            });

            const status = error.status === 404 ? 404 : 500;

            res.status(status).json({

                success: false,

                error: error.status === 404
                    ? "GitProHub project not found"
                    : error.message
            });
        }
    }
);

app.get(
    "/api/github/:username",
    async (req, res) => {

        const {
            username
        } = req.params;

        if (!isValidUsername(username)) {

            return res.status(400).json({

                success: false,

                message:
                    "A valid GitHub username is required"
            });
        }

        registerKnownAccount(
            username
        );

        console.log("");

        console.log(
            "=========================================="
        );

        console.log(
            `🔎 Checking GitHub account: ${username}`
        );

        console.log(
            "=========================================="
        );

        try {

            const repositories =
                await getUserRepositories(
                    username
                );

            if (!Array.isArray(repositories)) {

                return res.status(500).json({

                    success: false,

                    username,

                    error:
                        "Invalid repositories response"
                });
            }

            console.log(
                `📦 Public repositories found: ${repositories.length}`
            );

            const projects = [];

            let checked = 0;
            let saved = 0;
            let updated = 0;
            let errors = 0;

            for (
                const repository
                of repositories
            ) {

                checked++;

                console.log(
                    `🔍 [${checked}/${repositories.length}] ${username}/${repository.name}`
                );

                try {

                    const project =
                        await getProject(
                            username,
                            repository.name
                        );

                    if (project) {

                        projects.push(
                            project
                        );

                        registerKnownAccount(
                            username
                        );

                        const result =
                            await saveProject(
                                project
                            );

                        if (result?.added) {

                            saved++;

                            console.log(
                                `🆕 GitProHub project ADDED: ${username}/${repository.name}`
                            );

                        } else {

                            updated++;

                            console.log(
                                `🔄 GitProHub project UPDATED: ${username}/${repository.name}`
                            );
                        }
                    }

                } catch (error) {

                    errors++;

                    console.error(
                        `⚠️ Could not check ${username}/${repository.name}:`,
                        error.message
                    );
                }
            }

            console.log("");

            console.log(
                `🎯 GitProHub projects found: ${projects.length}`
            );

            console.log(
                `🆕 New projects saved: ${saved}`
            );

            console.log(
                `🔄 Existing projects updated: ${updated}`
            );

            console.log(
                `⚠️ Repository check errors: ${errors}`
            );

            res.json({

                success: true,

                username,

                repositories:
                    repositories.length,

                checked,

                total:
                    projects.length,

                saved,

                updated,

                errors,

                projects
            });

        } catch (error) {

            logger.error("api", "GitHub account check failed", {
                route: "GET /api/github/:username",
                username,
                status: error.status,
                error: error.message
            });

            const status = error.status === 404 ? 404 : 500;

            res.status(status).json({

                success: false,

                username,

                error: error.status === 404
                    ? "GitHub user not found"
                    : error.message
            });
        }
    }
);

app.post(
    "/api/discovery/run",
    async (req, res) => {

        try {

            const result =
                await runAutoDiscovery();

            res.json({

                success:
                    result?.success !== false,

                ...result
            });

        } catch (error) {

            logger.error("api", "Manual discovery failed", {
                route: "POST /api/discovery/run",
                error: error.message
            });

            res.status(500).json({

                success: false,

                error:
                    error.message
            });
        }
    }
);

app.get(
    "/api/discovery/status",
    (req, res) => {

        try {

            const status =
                getAutoDiscoveryStatus();

            res.json({

                success: true,

                ...status
            });

        } catch (error) {

            logger.error("api", "Failed to get discovery status", {
                route: "GET /api/discovery/status",
                error: error.message
            });

            res.status(500).json({

                success: false,

                error:
                    error.message
            });
        }
    }
);

const server =
    app.listen(
        PORT,
        () => {

            console.log("");

            console.log(
                "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
            );

            console.log(
                "🚀 GitProHub Backend Server"
            );

            console.log(
                "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
            );

            console.log(
                `🌐 API: http://localhost:${PORT}`
            );

            console.log(
                `🕐 Started: ${SERVER_START_TIME.toISOString()}`
            );

            console.log(
                "🔐 GitHub API: READY"
            );

            console.log(
                "📦 Project index: READY"
            );

            console.log(
                "🔎 Global discovery: ENABLED"
            );

            console.log(
                "👤 Account discovery: ENABLED"
            );

            console.log(
                "🆕 New project detection: ENABLED"
            );

            console.log(
                "🔄 Project auto-update: ENABLED"
            );

            console.log(
                "🗑️ Removed project detection: ENABLED"
            );

            console.log(
                "🛡️ Discovery error protection: ENABLED"
            );

            console.log(
                "♾️ Continuous discovery: ENABLED"
            );

            console.log(
                "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
            );

            console.log("");

            try {

                const discovery =
                    startAutoDiscovery(
                        DISCOVERY_INTERVAL
                    );

                if (discovery?.success) {

                    console.log(
                        "✅ Automatic discovery timer: ON"
                    );

                    console.log(
                        "⏱️ Discovery interval: 30 minutes"
                    );

                } else {

                    console.log(
                        "⚠️ Automatic discovery timer: NOT STARTED"
                    );
                }

            } catch (error) {

                console.error(
                    "❌ Failed to start automatic discovery:",
                    error.message
                );
            }

            console.log("");

            console.log(
                "📡 Manual discovery: POST /api/discovery/run"
            );

            console.log(
                "📊 Discovery status: GET /api/discovery/status"
            );

            console.log(
                "📦 Projects API: GET /api/projects"
            );

            console.log(
                "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
            );

            console.log("");
        }
    );

function shutdown(signal) {

    logger.info("server", "Shutdown signal received", { signal });

    server.close(
        () => {

            logger.info("server", "GitProHub server stopped");

            process.exit(0);
        }
    );
}

process.on(
    "SIGINT",
    () => {
        shutdown("SIGINT");
    }
);

process.on(
    "SIGTERM",
    () => {
        shutdown("SIGTERM");
    }
);
