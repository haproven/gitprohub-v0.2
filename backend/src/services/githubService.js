// =========================================================
// GitProHub - GitHub Service
// =========================================================

const logger = require("./logger");

const GITHUB_API =
    "https://api.github.com";

const DEFAULT_CACHE_TTL_MS =
    5 * 60 * 1000;

const MAX_CACHE_ENTRIES =
    500;

const FALLBACK_RATE_LIMIT_COOLDOWN_MS =
    60 * 1000;

const responseCache =
    new Map();

const rateLimitStates =
    new Map();


// =========================================================
// GITHUB HEADERS
// =========================================================

function getHeaders() {

    const headers = {

        Accept:
            "application/vnd.github+json",

        "X-GitHub-Api-Version":
            "2022-11-28"

    };


    /*
     * GitHub token available hai to
     * authenticated API request use hogi.
     */

    if (
        process.env.GITHUB_TOKEN
    ) {

        headers.Authorization =
            `Bearer ${process.env.GITHUB_TOKEN}`;

    }


    return headers;

}


// =========================================================
// VALIDATION HELPERS
// =========================================================

function isValidUsername(username) {
    if (typeof username !== "string") {
        return false;
    }

    const clean = username.trim();

    if (!clean) {
        return false;
    }

    if (
        clean.includes("/") ||
        clean.includes("\\") ||
        clean.includes(":") ||
        clean.includes(" ")
    ) {
        return false;
    }

    return /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/.test(clean);
}


function isValidRepo(
    repo
) {

    if (
        typeof repo !== "string"
    ) {
        return false;
    }

    const clean =
        repo.trim();


    if (!clean) {
        return false;
    }


    if (
        clean.toLowerCase() ===
            "undefined" ||
        clean.toLowerCase() ===
            "null" ||
        clean.toLowerCase() ===
            "unknown"
    ) {

        return false;

    }


    /*
     * Repository name me owner/repo nahi hona chahiye.
     */

    if (
        clean.includes("/") ||
        clean.includes("\\")
    ) {

        return false;

    }


    return true;

}


function isValidRepositoryPath(
    username,
    repo
) {

    return (
        isValidUsername(username) &&
        isValidRepo(repo)
    );

}


// =========================================================
// IN-MEMORY RESPONSE CACHE & RATE-LIMIT MONITORING
// =========================================================

function getCachedResponse(url) {

    const entry =
        responseCache.get(url);

    if (!entry) {
        return undefined;
    }

    if (Date.now() >= entry.expiresAt) {
        responseCache.delete(url);
        return undefined;
    }

    return entry.data;
}


function setCachedResponse(
    url,
    data,
    ttlMs = DEFAULT_CACHE_TTL_MS
) {

    if (
        !Number.isFinite(ttlMs) ||
        ttlMs <= 0
    ) {
        return;
    }

    if (
        responseCache.size >= MAX_CACHE_ENTRIES &&
        !responseCache.has(url)
    ) {
        const oldestKey =
            responseCache.keys().next().value;

        if (oldestKey !== undefined) {
            responseCache.delete(oldestKey);
        }
    }

    responseCache.set(url, {
        data,
        expiresAt: Date.now() + ttlMs
    });
}


function clearGitHubCache() {
    responseCache.clear();
}


function readHeader(headers, name) {

    if (!headers || !name) {
        return null;
    }

    if (typeof headers.get === "function") {
        return headers.get(name);
    }

    const lower = name.toLowerCase();

    for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() === lower) {
            return value;
        }
    }

    return null;
}


function getRateLimitResourceFromUrl(url) {

    if (!url || typeof url !== "string") {
        return "core";
    }

    try {
        const parsed = new URL(url);
        if (parsed.pathname.startsWith("/search/")) {
            return "search";
        }
    } catch {
        if (url.includes("/search/")) {
            return "search";
        }
    }

    return "core";
}


function getResourceName(
    headers,
    fallbackResource = "core"
) {

    const headerResource =
        readHeader(headers, "x-ratelimit-resource");

    if (
        headerResource &&
        String(headerResource).trim()
    ) {
        return String(headerResource)
            .trim()
            .toLowerCase();
    }

    return String(fallbackResource || "core")
        .trim()
        .toLowerCase() || "core";
}


function getOrCreateResourceState(
    resource = "core"
) {

    const key =
        String(resource || "core")
            .trim()
            .toLowerCase() || "core";

    if (!rateLimitStates.has(key)) {
        rateLimitStates.set(key, {
            resource: key,
            limit: null,
            remaining: null,
            reset: null,
            resetAt: null,
            isLimited: false,
            updatedAt: null
        });
    }

    return rateLimitStates.get(key);
}


function updateRateLimitFromHeaders(
    headers,
    fallbackResource = "core"
) {

    if (!headers) {
        return;
    }

    const resource =
        getResourceName(
            headers,
            fallbackResource
        );

    const state =
        getOrCreateResourceState(resource);

    const limitRaw =
        readHeader(headers, "x-ratelimit-limit");
    const remainingRaw =
        readHeader(headers, "x-ratelimit-remaining");
    const resetRaw =
        readHeader(headers, "x-ratelimit-reset");

    const limit =
        limitRaw !== null && limitRaw !== ""
            ? Number(limitRaw)
            : null;
    const remaining =
        remainingRaw !== null && remainingRaw !== ""
            ? Number(remainingRaw)
            : null;
    const reset =
        resetRaw !== null && resetRaw !== ""
            ? Number(resetRaw)
            : null;

    if (Number.isFinite(limit)) {
        state.limit = limit;
    }

    if (Number.isFinite(remaining)) {
        state.remaining = remaining;
    }

    if (Number.isFinite(reset)) {
        state.reset = reset;
        state.resetAt = reset * 1000;
    }

    if (
        Number.isFinite(limit) ||
        Number.isFinite(remaining) ||
        Number.isFinite(reset)
    ) {
        state.updatedAt =
            new Date().toISOString();
    }

    if (Number.isFinite(remaining)) {
        if (remaining > 0) {
            state.isLimited = false;
        } else if (remaining === 0) {
            state.isLimited = true;
            const resetIso = state.resetAt
                ? new Date(state.resetAt).toISOString()
                : "unknown";
            logger.warn(
                "github",
                "GitHub API rate limit reached",
                { resource, remaining: 0, resetAt: resetIso }
            );
        }
    }
}


function isRateLimitResponse(
    status,
    headers,
    message
) {

    if (status === 429) {
        return true;
    }

    if (status !== 403) {
        return false;
    }

    const remainingRaw =
        readHeader(headers, "x-ratelimit-remaining");

    if (
        remainingRaw !== null &&
        remainingRaw !== "" &&
        Number(remainingRaw) === 0
    ) {
        return true;
    }

    const retryAfter =
        readHeader(headers, "retry-after");

    if (retryAfter !== null && retryAfter !== "") {
        return true;
    }

    const lowerMsg =
        String(message || "").toLowerCase();

    return lowerMsg.includes("rate limit");
}


function markRateLimited(
    headers,
    fallbackResource = "core"
) {

    const resource =
        getResourceName(
            headers,
            fallbackResource
        );

    const state =
        getOrCreateResourceState(resource);

    state.isLimited = true;

    if (
        state.remaining === null ||
        state.remaining > 0
    ) {
        state.remaining = 0;
    }

    const retryAfterRaw =
        readHeader(headers, "retry-after");
    const retryAfterSec =
        retryAfterRaw !== null && retryAfterRaw !== ""
            ? Number(retryAfterRaw)
            : null;

    if (
        !state.resetAt ||
        state.resetAt <= Date.now()
    ) {
        if (
            Number.isFinite(retryAfterSec) &&
            retryAfterSec > 0
        ) {
            state.resetAt =
                Date.now() + retryAfterSec * 1000;
        } else {
            state.resetAt =
                Date.now() + FALLBACK_RATE_LIMIT_COOLDOWN_MS;
        }
    }

    state.updatedAt =
        new Date().toISOString();

    logger.warn(
        "github",
        "GitHub API rate limit exhausted; pausing requests",
        { resource, resetAt: new Date(state.resetAt).toISOString() }
    );

    return state.resetAt;
}


function checkRateLimitBeforeRequest(
    resource = "core"
) {

    const state =
        getOrCreateResourceState(resource);

    if (!state.isLimited) {
        return;
    }

    const now = Date.now();

    if (
        state.resetAt &&
        now >= state.resetAt
    ) {
        state.isLimited = false;

        if (state.remaining === 0) {
            state.remaining = null;
        }

        logger.info(
            "github",
            "GitHub API rate-limit reset time reached; resuming requests",
            { resource: state.resource }
        );

        return;
    }

    const resetIso = state.resetAt
        ? new Date(state.resetAt).toISOString()
        : "unknown";
    const waitSec = state.resetAt
        ? Math.max(1, Math.ceil((state.resetAt - now) / 1000))
        : 60;

    const error = new Error(
        `GitHub API rate limit exhausted for '${state.resource}'. Resets at ${resetIso} (in ${waitSec}s)`
    );

    error.status = 429;
    error.isRateLimit = true;
    error.resetAt = state.resetAt;
    error.resource = state.resource;

    throw error;
}


function getRateLimitStatus(resource) {

    if (resource) {
        const state =
            getOrCreateResourceState(resource);

        return {
            ...state,
            resetAtIso: state.resetAt
                ? new Date(state.resetAt).toISOString()
                : null
        };
    }

    const core =
        getOrCreateResourceState("core");

    const resources = {};

    for (const [key, state] of rateLimitStates.entries()) {
        resources[key] = {
            ...state,
            resetAtIso: state.resetAt
                ? new Date(state.resetAt).toISOString()
                : null
        };
    }

    return {
        ...core,
        resetAtIso: core.resetAt
            ? new Date(core.resetAt).toISOString()
            : null,
        resources
    };
}


function resetRateLimitStatus(resource) {

    if (resource) {
        const key =
            String(resource)
                .trim()
                .toLowerCase();
        rateLimitStates.delete(key);
        return;
    }

    rateLimitStates.clear();
}


// =========================================================
// GITHUB REQUEST
// =========================================================

async function githubRequest(
    url,
    options = {}
) {

    if (!options.skipCache) {
        const cached =
            getCachedResponse(url);

        if (cached !== undefined) {
            return cached;
        }
    }

    const requestResource =
        getRateLimitResourceFromUrl(url);

    checkRateLimitBeforeRequest(
        requestResource
    );

    const response =
        await fetch(
            url,
            {
                headers:
                    getHeaders(),
                signal:
                    AbortSignal.timeout(10000)
            }
        );

    updateRateLimitFromHeaders(
        response.headers,
        requestResource
    );


    /*
     * Successful response.
     */

    if (
        response.ok
    ) {

        const data =
            await response.json();

        if (!options.skipCache) {
            setCachedResponse(
                url,
                data,
                options.ttlMs
            );
        }

        return data;

    }


    /*
     * Read GitHub error body.
     */

    let text = "";

    try {

        text =
            await response.text();

    } catch {

        text = "";

    }


    /*
     * Keep error short enough for logs.
     */

    let message =
        text || response.statusText || "Unknown GitHub error";


    try {

        const parsed =
            JSON.parse(text);

        if (
            parsed?.message
        ) {

            message =
                parsed.message;

        }

    } catch {

        // Keep original text.

    }


    const rateLimited =
        isRateLimitResponse(
            response.status,
            response.headers,
            message
        );

    const limitedResetAt = rateLimited
        ? markRateLimited(
            response.headers,
            requestResource
        )
        : null;


    const error =
        new Error(
            `GitHub API ${response.status}: ${message}`
        );


    /*
     * Useful for callers.
     */

    error.status =
        response.status;

    error.url =
        url;

    error.isRateLimit =
        rateLimited;

    error.resetAt =
        limitedResetAt;

    error.resource =
        rateLimited
            ? getResourceName(
                response.headers,
                requestResource
            )
            : null;


    if (response.status !== 404 && !rateLimited) {
        logger.error("github", "GitHub API request failed", {
            status: response.status,
            url,
            message
        });
    }

    throw error;

}


// =========================================================
// GET USER
// =========================================================

async function getUser(
    username
) {

    if (
        !isValidUsername(
            username
        )
    ) {

        throw new Error(
            `Invalid GitHub username: ${username}`
        );

    }


    return githubRequest(

        `${GITHUB_API}/users/` +
        `${encodeURIComponent(username)}`

    );

}


// =========================================================
// GET REPOSITORY
// =========================================================

async function getRepository(
    username,
    repo
) {

    if (
        !isValidRepositoryPath(
            username,
            repo
        )
    ) {

        throw new Error(
            `Invalid GitHub repository: ${username}/${repo}`
        );

    }


    return githubRequest(

        `${GITHUB_API}/repos/` +
        `${encodeURIComponent(username)}/` +
        `${encodeURIComponent(repo)}`

    );

}


// =========================================================
// GET USER REPOSITORIES - ONE PAGE
// =========================================================

async function getUserRepositoriesPage(
    username,
    page = 1,
    perPage = 100
) {

    if (
        !isValidUsername(
            username
        )
    ) {

        throw new Error(
            `Invalid GitHub username: ${username}`
        );

    }


    /*
     * Safety validation.
     */

    page =
        Math.max(
            1,
            Number(page) || 1
        );


    perPage =
        Math.min(
            100,
            Math.max(
                1,
                Number(perPage) || 100
            )
        );


    return githubRequest(

        `${GITHUB_API}/users/` +
        `${encodeURIComponent(username)}/repos` +

        `?per_page=${perPage}` +

        `&page=${page}` +

        `&sort=updated` +

        `&direction=desc`

    );

}


// =========================================================
// GET ALL USER REPOSITORIES
// =========================================================
//
// 100 se zyada repositories hone par bhi
// pagination ke through repositories fetch hongi.
//
// =========================================================

async function getUserRepositories(
    username
) {

    if (
        !isValidUsername(
            username
        )
    ) {

        console.log(
            `⏭️ Invalid GitHub username skipped: ${username}`
        );

        return [];

    }


    const allRepositories =
        [];

    let page =
        1;

    const perPage =
        100;


    /*
     * Safety limit.
     */

    const MAX_PAGES =
        100;


    while (
        page <= MAX_PAGES
    ) {

        const repositories =
            await getUserRepositoriesPage(
                username,
                page,
                perPage
            );


        if (
            !Array.isArray(
                repositories
            )
        ) {

            break;

        }


        allRepositories.push(
            ...repositories
        );


        console.log(
            `📦 ${username} repositories page ${page}: ${repositories.length}`
        );


        /*
         * Last page.
         */

        if (
            repositories.length <
            perPage
        ) {

            break;

        }


        page++;

    }


    /*
     * Safety message.
     */

    if (
        page > MAX_PAGES
    ) {

        console.log(
            `⚠️ Repository pagination safety limit reached for ${username}.`
        );

    }


    /*
     * Remove duplicate repositories.
     */

    const unique =
        new Map();


    for (
        const repository
        of allRepositories
    ) {

        if (
            !repository?.name
        ) {

            continue;

        }


        const name =
            String(
                repository.name
            ).trim();


        if (
            !isValidRepo(
                name
            )
        ) {

            continue;

        }


        const key =
            name.toLowerCase();


        if (
            !unique.has(
                key
            )
        ) {

            unique.set(
                key,
                repository
            );

        }

    }


    return Array.from(
        unique.values()
    );

}


// =========================================================
// GET ROOT gitprohub.md
// =========================================================
//
// IMPORTANT:
// Only root-level gitprohub.md is accepted.
//
// =========================================================

async function getGitProHubFile(
    username,
    repo
) {

    if (
        !isValidRepositoryPath(
            username,
            repo
        )
    ) {

        return null;

    }


    try {

        const data =
            await githubRequest(

                `${GITHUB_API}/repos/` +
                `${encodeURIComponent(username)}/` +
                `${encodeURIComponent(repo)}/contents/gitprohub.md`

            );


        if (
            !data ||
            !data.content
        ) {

            return null;

        }


        return Buffer
            .from(
                data.content,
                "base64"
            )
            .toString("utf8");


    } catch (error) {

        /*
         * 404 means root gitprohub.md
         * does not exist.
         *
         * This is NOT an error.
         */

        if (
            error.status === 404
        ) {

            return null;

        }


        /*
         * Other API/network errors must
         * propagate to caller.
         */

        throw error;

    }

}


// =========================================================
// GET README
// =========================================================

async function getReadme(
    username,
    repo
) {

    if (
        !isValidRepositoryPath(
            username,
            repo
        )
    ) {

        return "";

    }


    try {

        const data =
            await githubRequest(

                `${GITHUB_API}/repos/` +
                `${encodeURIComponent(username)}/` +
                `${encodeURIComponent(repo)}/readme`

            );


        if (
            !data ||
            !data.content
        ) {

            return "";

        }


        return Buffer
            .from(
                data.content,
                "base64"
            )
            .toString("utf8");


    } catch (error) {

        /*
         * README is optional.
         *
         * Missing README should not
         * make project fail.
         */

        if (
            error.status === 404
        ) {

            return "";

        }


        /*
         * Rate-limit errors must propagate
         * instead of being silently swallowed.
         */

        if (
            error.isRateLimit ||
            error.status === 429
        ) {

            throw error;

        }


        /*
         * Other README errors are also
         * ignored because README is
         * optional.
         */

        return "";

    }

}


// =========================================================
// GET IMAGE FROM README
// =========================================================

function getImageFromReadme(
    readme
) {

    if (
        !readme
    ) {

        return null;

    }


    /*
     * Markdown image.
     */

    const markdownImage =
        readme.match(
            /!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/i
        );


    if (
        markdownImage &&
        markdownImage[1]
    ) {

        return markdownImage[1];

    }


    /*
     * HTML image.
     */

    const htmlImage =
        readme.match(
            /<img[^>]+src=["'](https?:\/\/[^"']+)["']/i
        );


    if (
        htmlImage &&
        htmlImage[1]
    ) {

        return htmlImage[1];

    }


    return null;

}


// =========================================================
// GET FILE METADATA
// =========================================================

async function getFileMetadata(
    username,
    repo,
    filePath
) {

    if (
        !isValidRepositoryPath(
            username,
            repo
        )
    ) {

        return null;

    }


    if (
        !filePath ||
        typeof filePath !== "string"
    ) {

        return null;

    }


    try {

        return await githubRequest(

            `${GITHUB_API}/repos/` +
            `${encodeURIComponent(username)}/` +
            `${encodeURIComponent(repo)}/contents/` +
            `${filePath
                .split("/")
                .map(
                    part =>
                        encodeURIComponent(part)
                )
                .join("/")}`

        );


    } catch (error) {

        /*
         * File missing = optional.
         */

        if (
            error.status === 404
        ) {

            return null;

        }


        /*
         * IMPORTANT:
         *
         * API/network/rate-limit errors
         * should NOT silently disappear.
         */

        throw error;

    }

}


// =========================================================
// GET gitprohub.md METADATA
// =========================================================

async function getGitProHubFileMetadata(
    username,
    repo
) {

    return getFileMetadata(

        username,
        repo,

        "gitprohub.md"

    );

}


// =========================================================
// GITHUB CODE SEARCH
// =========================================================

async function searchGitHubCode(
    query,
    page = 1,
    perPage = 100
) {

    if (
        !query ||
        typeof query !== "string"
    ) {

        throw new Error(
            "GitHub search query is required."
        );

    }


    page =
        Math.max(
            1,
            Number(page) || 1
        );


    perPage =
        Math.min(
            100,
            Math.max(
                1,
                Number(perPage) || 100
            )
        );


    const encodedQuery =
        encodeURIComponent(
            query
        );


    return githubRequest(

        `${GITHUB_API}/search/code` +

        `?q=${encodedQuery}` +

        `&per_page=${perPage}` +

        `&page=${page}`

    );

}


// =========================================================
// SEARCH gitprohub.md
// =========================================================
//
// Root-level gitprohub.md.
//
// GitHub Code Search query:
// filename:gitprohub.md
//
// =========================================================

async function searchGitProHubFiles(
    page = 1,
    perPage = 100
) {

    return searchGitHubCode(

        "filename:gitprohub.md",

        page,

        perPage

    );

}


// =========================================================
// GET SEARCH RESULT OWNER
// =========================================================

function getSearchResultOwner(
    item
) {

    if (
        !item
    ) {

        return null;

    }


    let username =
        null;


    /*
     * repository.owner.login
     */

    if (
        item.repository?.owner?.login
    ) {

        username =
            item.repository.owner.login;

    }


    /*
     * repository.full_name
     */

    else if (
        item.repository?.full_name
    ) {

        const parts =
            String(
                item.repository.full_name
            ).split("/");


        if (
            parts.length >= 2
        ) {

            username =
                parts[0].trim();

        }

    }


    /*
     * repository.name may contain
     * owner/repo in some responses.
     */

    else if (
        item.repository?.name &&
        String(
            item.repository.name
        ).includes("/")
    ) {

        const parts =
            String(
                item.repository.name
            ).split("/");


        username =
            parts[0].trim();

    }


    if (
        !isValidUsername(
            username
        )
    ) {

        return null;

    }


    return String(
        username
    ).trim();

}


// =========================================================
// GET SEARCH RESULT REPOSITORY
// =========================================================

function getSearchResultRepository(
    item
) {

    if (
        !item
    ) {

        return null;

    }


    let repo =
        null;


    /*
     * repository.name
     *
     * GitHub Code Search normally provides
     * the repository name here.
     */

    if (
        item.repository?.name
    ) {

        repo =
            String(
                item.repository.name
            ).trim();

    }


    /*
     * Fallback: full_name
     */

    else if (
        item.repository?.full_name
    ) {

        const parts =
            String(
                item.repository.full_name
            ).split("/");


        if (
            parts.length >= 2
        ) {

            repo =
                parts
                    .slice(1)
                    .join("/")
                    .trim();

        }

    }


    /*
     * Some API responses may expose
     * name directly.
     */

    else if (
        item.name
    ) {

        repo =
            String(
                item.name
            ).trim();

    }


    /*
     * If repository.name itself is owner/repo,
     * extract only repository part.
     */

    if (
        repo &&
        repo.includes("/")
    ) {

        repo =
            repo
                .split("/")
                .slice(1)
                .join("/")
                .trim();

    }


    if (
        !isValidRepo(
            repo
        )
    ) {

        return null;

    }


    return repo;

}


// =========================================================
// GLOBAL GITHUB CRAWLER
// =========================================================
//
// Search:
//     filename:gitprohub.md
//
// Result:
//     username
//     repo
//
// No username hardcoded.
//
// =========================================================

async function crawlGitHubGitProHubFiles() {

    const repositories =
        new Map();


    console.log("");

    console.log(
        "🔎 Global GitHub search: filename:gitprohub.md"
    );

    console.log(
        "🌍 Searching across public GitHub repositories..."
    );


    const perPage =
        100;

    let page =
        1;

    let searchCompleted =
        false;


    /*
     * GitHub Code Search has a finite
     * searchable result window.
     */

    const MAX_SEARCH_PAGES =
        10;


    while (
        page <= MAX_SEARCH_PAGES
    ) {

        let result;


        try {

            result =
                await searchGitProHubFiles(
                    page,
                    perPage
                );


        } catch (error) {

            console.error(
                `❌ GitHub global search failed on page ${page}:`,
                error.message
            );


            /*
             * IMPORTANT:
             *
             * Already discovered repositories
             * are preserved.
             *
             * Do not delete existing projects.
             */

            break;

        }


        const items =
            Array.isArray(
                result?.items
            )
                ? result.items
                : [];


        console.log(
            `📦 Global search page ${page}: ${items.length} result(s)`
        );


        /*
         * No more results.
         */

        if (
            items.length === 0
        ) {

            searchCompleted =
                true;

            break;

        }


        /*
         * Process search results.
         */

        for (
            const item
            of items
        ) {

            const username =
                getSearchResultOwner(
                    item
                );


            const repo =
                getSearchResultRepository(
                    item
                );


            /*
             * Reject malformed search result.
             */

            if (
                !isValidRepositoryPath(
                    username,
                    repo
                )
            ) {

                console.log(
                    "⏭️ Invalid GitHub search result skipped."
                );

                continue;

            }


            const key =
                `${username}/${repo}`
                    .toLowerCase();


            /*
             * Unique repository.
             */

            if (
                !repositories.has(
                    key
                )
            ) {

                repositories.set(
                    key,
                    {
                        username,
                        repo
                    }
                );

            }

        }


        /*
         * Less than perPage =
         * last page.
         */

        if (
            items.length <
            perPage
        ) {

            searchCompleted =
                true;

            break;

        }


        page++;

    }


    /*
     * Safety limit reached.
     */

    if (
        page > MAX_SEARCH_PAGES
    ) {

        console.log(
            "⚠️ Global search page safety limit reached."
        );

    }


    /*
     * Final result.
     */

    const result =
        Array.from(
            repositories.values()
        );


    console.log("");

    console.log(
        `🌐 Unique GitHub repositories found: ${result.length}`
    );


    /*
     * Unique accounts.
     */

    const accountMap =
        new Map();


    for (
        const repository
        of result
    ) {

        const username =
            repository.username;


        const key =
            username.toLowerCase();


        if (
            !accountMap.has(
                key
            )
        ) {

            accountMap.set(
                key,
                username
            );

        }

    }


    console.log(
        `👥 Unique GitHub accounts discovered: ${accountMap.size}`
    );


    for (
        const username
        of accountMap.values()
    ) {

        console.log(
            `   👤 ${username}`
        );

    }


    console.log("");


    for (
        const repository
        of result
    ) {

        console.log(
            `   • ${repository.username}/${repository.repo}`
        );

    }


    if (
        searchCompleted
    ) {

        console.log(
            "✅ Global GitHub search completed."
        );

    } else {

        console.log(
            "⚠️ Global GitHub search stopped before complete pagination."
        );

    }


    return result;

}


// =========================================================
// EXPORTS
// =========================================================

module.exports = {
    githubRequest,
    getRateLimitStatus,
    resetRateLimitStatus,
    clearGitHubCache,
    getUser,
    getRepository,
    getUserRepositoriesPage,
    getUserRepositories,
    getGitProHubFile,
    getGitProHubFileMetadata,
    getReadme,
    getImageFromReadme,
    getFileMetadata,
    searchGitHubCode,
    searchGitProHubFiles,
    getSearchResultOwner,
    getSearchResultRepository,
    crawlGitHubGitProHubFiles,

    // IMPORTANT
    isValidUsername,
    isValidRepositoryPath
};


