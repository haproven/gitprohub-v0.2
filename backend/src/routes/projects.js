const express = require("express");

const {
    getAllProjects,
    getProjectByUrl,
    searchProjects,
    removeProject
} = require("../services/projectIndexService");

const {
    discoverProjects,
    discoverProjectsByUser
} = require("../services/discoveryService");

const {
    runAutoDiscovery
} = require("../services/autoDiscoveryService");

const {
    isValidRepositoryPath
} = require("../services/githubService");

const logger = require("../services/logger");


const router = express.Router();


// ==========================================
// Manual Automatic Discovery
// ==========================================

router.get("/auto-discover", async (req, res) => {

    try {

        await runAutoDiscovery();


        res.json({

            success: true,

            message:
                "Automatic discovery completed successfully"

        });


    } catch (error) {

        console.error(
            "Auto discovery error:",
            error
        );


        res.status(500).json({

            success: false,

            error:
                error.message

        });

    }

});


// ==========================================
// Discover Projects By GitHub Username
// ==========================================

router.get("/discover/:username", async (req, res) => {

    try {

        const username =
            req.params.username.trim();


        if (!username) {

            return res.status(400).json({

                success: false,

                message:
                    "GitHub username is required"

            });

        }


        const result =
            await discoverProjectsByUser(
                username
            );


        res.json({

            success: true,

            username:
                username,

            total:
                result.length,

            projects:
                result

        });


    } catch (error) {

        console.error(
            "Username discovery error:",
            error
        );


        res.status(500).json({

            success: false,

            error:
                error.message

        });

    }

});


// ==========================================
// Global GitProHub Discovery
// ==========================================

router.get("/discover", async (req, res) => {

    try {

        const page =
            Math.max(
                Number(req.query.page) || 1,
                1
            );


        const perPage =
            Math.min(
                Math.max(
                    Number(req.query.per_page) || 30,
                    1
                ),
                100
            );


        const result =
            await discoverProjects(
                page,
                perPage
            );


        res.json({

            success: true,

            ...result

        });


    } catch (error) {

        console.error(
            "Global discovery error:",
            error
        );


        res.status(500).json({

            success: false,

            error:
                error.message

        });

    }

});


// ==========================================
// Featured Projects
// ==========================================

router.get("/featured", (req, res) => {

    const projects =
        getAllProjects().filter(
            project =>
                project.featured === true
        );


    res.json({

        success: true,

        total:
            projects.length,

        projects:
            projects

    });

});


// ==========================================
// Projects By Category
// ==========================================

router.get("/category/:category", (req, res) => {

    const category =
        req.params.category
            .trim()
            .toLowerCase();


    const projects =
        getAllProjects().filter(
            project =>
                project.category
                    ?.toLowerCase() === category
        );


    res.json({

        success: true,

        category:
            req.params.category,

        total:
            projects.length,

        projects:
            projects

    });

});


// ==========================================
// Projects By Tag
// ==========================================

router.get("/tag/:tag", (req, res) => {

    const tag =
        req.params.tag
            .trim()
            .toLowerCase();


    const projects =
        getAllProjects().filter(
            project =>
                Array.isArray(project.tags) &&
                project.tags.some(
                    item =>
                        item
                            .toLowerCase()
                            === tag
                )
        );


    res.json({

        success: true,

        tag:
            req.params.tag,

        total:
            projects.length,

        projects:
            projects

    });

});


// ==========================================
// Search Projects
// ==========================================

router.get("/search", (req, res) => {

    const query =
        (req.query.q || "").trim();


    const projects =
        searchProjects(query);


    res.json({

        success: true,

        query:
            query,

        total:
            projects.length,

        projects:
            projects

    });

});


// ==========================================
// Single Project
// ==========================================

router.get("/project", (req, res) => {

    const url =
        (req.query.url || "").trim();


    if (!url) {

        return res.status(400).json({

            success: false,

            message:
                "Project URL is required"

        });

    }


    const project =
        getProjectByUrl(url);


    if (!project) {

        return res.status(404).json({

            success: false,

            message:
                "Project not found"

        });

    }


    res.json({

        success: true,

        project:
            project

    });

});


// ==========================================
// All Projects
// ==========================================

router.get("/", (req, res) => {

    const projects =
        getAllProjects();


    res.json({

        success: true,

        total:
            projects.length,

        projects:
            projects

    });

});


// ==========================================
// Remove Project
// ==========================================

function parseGitHubProjectUrl(rawUrl) {

    try {
        const parsed = new URL(rawUrl);

        if (
            parsed.protocol !== "http:" &&
            parsed.protocol !== "https:"
        ) {
            return null;
        }

        const host = parsed.hostname.toLowerCase();

        if (
            host !== "github.com" &&
            host !== "www.github.com"
        ) {
            return null;
        }

        const parts = parsed.pathname
            .split("/")
            .filter(Boolean);

        if (parts.length !== 2) {
            return null;
        }

        const username = parts[0].trim();
        const repo = parts[1].trim().replace(/\.git$/i, "");

        if (!isValidRepositoryPath(username, repo)) {
            return null;
        }

        return { username, repo };
    } catch {
        return null;
    }
}


router.delete("/", async (req, res) => {

    const url =
        typeof req.query.url === "string"
            ? req.query.url.trim()
            : "";


    if (!url) {

        return res.status(400).json({

            success: false,

            message:
                "Project URL is required"

        });

    }

    const parsedRepo =
        parseGitHubProjectUrl(url);

    if (!parsedRepo) {

        return res.status(400).json({

            success: false,

            message:
                "Valid GitHub project URL is required"

        });

    }


    try {

        const removed =
            await removeProject(
                parsedRepo.username,
                parsedRepo.repo
            );


        if (!removed) {

            return res.status(404).json({

                success: false,

                message:
                    "Project not found"

            });

        }


        return res.json({

            success: true,

            message:
                "Project removed successfully"

        });

    } catch (error) {

        logger.error("api", "Remove project error", {
            route: "DELETE /",
            username: parsedRepo.username,
            repo: parsedRepo.repo,
            error: error.message
        });

        return res.status(500).json({

            success: false,

            error:
                error.message

        });

    }

});


module.exports = router;
 
