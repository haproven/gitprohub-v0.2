const fs = require("fs");
const path = require("path");

const {
    ensureDirForFile,
    readJsonArray,
    writeJsonSafe,
    enqueueJsonWrite
} = require("./jsonFileStore");

const logger = require("./logger");

const DATA_DIR =
    process.env.DATA_DIR ||
    path.resolve(__dirname, "../../data");

const INDEX_FILE = path.join(
    DATA_DIR,
    "projects.json"
);

function ensureDataDirectory() {

    ensureDirForFile(INDEX_FILE);
}

function readProjects() {

    return readJsonArray(
        INDEX_FILE,
        { fallbackKey: "projects" }
    );
}

function writeProjects(
    projects = []
) {

    const safeProjects =
        Array.isArray(projects)
            ? projects
            : [];

    writeJsonSafe(
        INDEX_FILE,
        safeProjects
    );
}

function enqueueProjectWrite(taskFn) {

    return enqueueJsonWrite(
        INDEX_FILE,
        taskFn
    );
}

function getProjectKey(
    projectOrUsername,
    repoName
) {

    if (!projectOrUsername) {
        return null;
    }

    let username = "";
    let repo = "";

    if (typeof projectOrUsername === "string") {
        username = projectOrUsername;
        repo = repoName || "";
    } else if (typeof projectOrUsername === "object") {
        username =
            projectOrUsername?.developer?.username ||
            projectOrUsername?.github?.owner?.login ||
            projectOrUsername?.owner?.login ||
            projectOrUsername?.username ||
            "";

        repo =
            projectOrUsername?.github?.name ||
            projectOrUsername?.repo ||
            projectOrUsername?.repository?.name ||
            "";
    }

    const cleanUsername =
        String(username).trim();

    const cleanRepo =
        String(repo).trim();

    if (
        !cleanUsername ||
        !cleanRepo
    ) {
        return null;
    }

    return (
        `${cleanUsername}/${cleanRepo}`
    ).toLowerCase();
}

function normalizeProject(
    project
) {

    if (
        !project ||
        typeof project !== "object"
    ) {
        return null;
    }

    const key =
        getProjectKey(
            project
        );

    if (!key) {
        return null;
    }

    return project;
}

function removeDuplicateProjects(
    projects = []
) {

    if (
        !Array.isArray(projects)
    ) {
        return [];
    }

    const unique =
        new Map();

    for (
        const project
        of projects
    ) {

        const key =
            getProjectKey(
                project
            );

        if (!key) {
            continue;
        }

        if (
            !unique.has(
                key
            )
        ) {

            unique.set(
                key,
                project
            );
        }
    }

    return Array.from(
        unique.values()
    );
}

function saveProject(
    project
) {

    const normalizedProject =
        normalizeProject(
            project
        );

    if (
        !normalizedProject
    ) {

        logger.error(
            "project-index",
            "Cannot save project: invalid project key"
        );

        return Promise.resolve({

            added: false,

            updated: false,

            project: null,

            key: null
        });
    }

    return enqueueProjectWrite(() => {

    let projects =
        readProjects();

    projects =
        removeDuplicateProjects(
            projects
        );

    const key =
        getProjectKey(
            normalizedProject
        );

    const index =
        projects.findIndex(
            existing =>
                getProjectKey(
                    existing
                ) === key
        );

    const now =
        new Date().toISOString();

    const oldProject =
        index !== -1
            ? projects[index]
            : null;

    const oldSync =
        oldProject?.sync &&
        typeof oldProject.sync === "object"
            ? oldProject.sync
            : {};

    if (
        index === -1
    ) {

        const newProject = {

            ...normalizedProject,

            sync: {

                ...(normalizedProject.sync || {}),

                firstSeenAt:
                    normalizedProject?.sync
                        ?.firstSeenAt ||
                    now,

                lastCheckedAt:
                    now,

                lastUpdatedAt:
                    now
            }
        };

        projects.push(
            newProject
        );

        projects =
            removeDuplicateProjects(
                projects
            );

        writeProjects(
            projects
        );

        console.log(
            `🆕 Added: ${key}`
        );

        return {

            added: true,

            updated: false,

            project:
                newProject,

            key
        };
    }

    const updatedProject = {

        ...oldProject,

        ...normalizedProject,

        sync: {

            ...oldSync,

            ...(normalizedProject.sync || {}),

            firstSeenAt:
                oldSync.firstSeenAt ||
                normalizedProject?.sync
                    ?.firstSeenAt ||
                now,

            lastCheckedAt:
                now,

            lastUpdatedAt:
                now
        }
    };

    projects[index] =
        updatedProject;

    projects =
        removeDuplicateProjects(
            projects
        );

    writeProjects(
        projects
    );

    console.log(
        `🔄 Updated: ${key}`
    );

    return {

        added: false,

        updated: true,

        project:
            updatedProject,

        key
    };
    });
}

function removeProject(
    username,
    repo
) {

    if (
        !username ||
        !repo
    ) {
        return Promise.resolve(false);
    }

    return enqueueProjectWrite(() => {

    const projects =
        readProjects();

    const key =
        `${String(username).trim()}/${String(repo).trim()}`
            .toLowerCase();

    const filtered =
        projects.filter(
            project =>
                getProjectKey(
                    project
                ) !== key
        );

    if (
        filtered.length ===
        projects.length
    ) {
        return false;
    }

    writeProjects(
        filtered
    );

    console.log(
        `🗑️ Removed: ${key}`
    );

    return true;
    });
}

function removeMissingProjects(
    discoveredKeys = []
) {

    return enqueueProjectWrite(() => {

    const projects =
        readProjects();

    const validKeys =
        new Set(
            Array.isArray(
                discoveredKeys
            )
                ? discoveredKeys
                    .filter(Boolean)
                    .map(
                        key =>
                            String(key)
                                .trim()
                                .toLowerCase()
                    )
                : []
        );

    const removed = [];

    const filtered =
        projects.filter(
            project => {

                const key =
                    getProjectKey(
                        project
                    );

                if (!key) {

                    return false;
                }

                if (
                    validKeys.has(
                        key
                    )
                ) {

                    return true;
                }

                removed.push(
                    key
                );

                return false;
            }
        );

    if (
        removed.length > 0
    ) {

        writeProjects(
            filtered
        );

        for (
            const key
            of removed
        ) {

            console.log(
                `🗑️ Missing/Removed: ${key}`
            );
        }
    }

    return removed;
    });
}

function getProjects() {

    return removeDuplicateProjects(
        readProjects()
    );
}

function getPaginatedProjects({
    page = 1,
    limit = 20
} = {}) {

    const allProjects =
        getProjects();

    const total =
        allProjects.length;

    const safeLimit =
        Math.min(Math.max(1, limit), 100);

    const safePage =
        Math.max(1, page);

    const totalPages =
        total === 0
            ? 0
            : Math.ceil(total / safeLimit);

    const startIndex =
        (safePage - 1) * safeLimit;

    const projects =
        allProjects.slice(
            startIndex,
            startIndex + safeLimit
        );

    return {
        total,
        projects,
        pagination: {
            page: safePage,
            limit: safeLimit,
            total,
            totalPages,
            hasNextPage: safePage < totalPages,
            hasPrevPage: safePage > 1 && safePage <= totalPages
        }
    };
}

function getProjectFromIndex(
    username,
    repo
) {

    if (
        !username ||
        !repo
    ) {
        return null;
    }

    const key =
        `${String(username).trim()}/${String(repo).trim()}`
            .toLowerCase();

    const projects =
        readProjects();

    return (
        projects.find(
            project =>
                getProjectKey(
                    project
                ) === key
        ) ||
        null
    );
}

function getIndexStats() {

    const projects =
        removeDuplicateProjects(
            readProjects()
        );

    let lastUpdated =
        null;

    for (
        const project
        of projects
    ) {

        const date =
            project?.sync?.lastCheckedAt ||
            project?.sync?.lastUpdatedAt ||
            null;

        if (!date) {
            continue;
        }

        if (
            !lastUpdated ||
            date > lastUpdated
        ) {

            lastUpdated =
                date;
        }
    }

    return {

        total:
            projects.length,

        lastUpdated
    };
}

function getProjectCount() {

    return removeDuplicateProjects(
        readProjects()
    ).length;
}

module.exports = {

    saveProject,

    removeProject,

    removeMissingProjects,

    getProjects,

    getPaginatedProjects,

    getProjectCount,

    getProjectFromIndex,

    getIndexStats,

    readProjects,

    writeProjects,

    enqueueProjectWrite,

    getProjectKey
};
