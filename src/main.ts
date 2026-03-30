import { Plugin } from "obsidian";
import { exec } from "child_process";

type GitStatus = "modified" | "new";

const POLL_INTERVAL_MS = 3000;
const DEBOUNCE_MS = 50;
const GIT_CLASSES = ["git-modified", "git-new", "git-has-changes"];
const GIT_SELECTOR = ".git-modified, .git-new, .git-has-changes";

function getGitStatus(cwd: string): Promise<Map<string, GitStatus>> {
	return new Promise((resolve) => {
		exec("git status --porcelain -uall", { cwd }, (error, stdout) => {
			if (error) {
				resolve(new Map());
				return;
			}

			const map = new Map<string, GitStatus>();

			for (const line of stdout.split("\n")) {
				if (line.length < 4) continue;

				const x = line[0];
				const y = line[1];
				let path = line.substring(3);

				// Handle renames: "R  old -> new"
				const renameIdx = path.indexOf(" -> ");
				if (renameIdx !== -1) {
					path = path.substring(renameIdx + 4);
				}

				// Remove trailing slash if present
				path = path.replace(/\/$/, "");

				// Strip surrounding quotes from paths with spaces
				if (path.startsWith('"') && path.endsWith('"')) {
					path = path.slice(1, -1);
				}

				// Skip deleted files — they won't appear in the file explorer
				if (x === "D" || y === "D") continue;

				let status: GitStatus;
				if (x === "?" && y === "?") {
					status = "new";
				} else if (x === "A" || y === "A") {
					status = "new";
				} else {
					status = "modified";
				}

				map.set(path, status);
			}

			resolve(map);
		});
	});
}

function getAncestorFolders(filePath: string): string[] {
	const parts = filePath.split("/");
	const folders: string[] = [];
	for (let i = 1; i < parts.length; i++) {
		folders.push(parts.slice(0, i).join("/"));
	}
	return folders;
}

export default class GitStatusColorsPlugin extends Plugin {
	private gitStatusMap: Map<string, GitStatus> = new Map();
	private observer: MutationObserver | null = null;
	private debounceTimer: ReturnType<typeof setTimeout> | null = null;

	async onload() {
		await this.pollGitStatus();
		this.startPolling();

		this.app.workspace.onLayoutReady(() => {
			this.setupObserver();
		});

		this.registerEvent(
			this.app.workspace.on("layout-change", () => {
				this.setupObserver();
			})
		);
	}

	onunload() {
		this.clearDecorations();
		this.observer?.disconnect();
		this.observer = null;
		if (this.debounceTimer !== null) {
			clearTimeout(this.debounceTimer);
		}
	}

	private startPolling() {
		this.registerInterval(
			window.setInterval(() => this.pollGitStatus(), POLL_INTERVAL_MS)
		);
	}

	private async pollGitStatus() {
		const basePath = (this.app.vault.adapter as any).basePath;
		if (!basePath) return;

		this.gitStatusMap = await getGitStatus(basePath);
		this.applyDecorations();
	}

	private setupObserver() {
		const leaves = this.app.workspace.getLeavesOfType("file-explorer");
		if (leaves.length === 0) return;

		const container = leaves[0].view.containerEl;
		if (!container) return;

		// Don't re-observe the same container
		if (this.observer) {
			this.observer.disconnect();
		}

		this.observer = new MutationObserver(() => {
			this.debouncedApply();
		});

		this.observer.observe(container, {
			childList: true,
			subtree: true,
		});

		this.applyDecorations();
	}

	private debouncedApply() {
		if (this.debounceTimer !== null) {
			clearTimeout(this.debounceTimer);
		}
		this.debounceTimer = setTimeout(() => {
			this.applyDecorations();
			this.debounceTimer = null;
		}, DEBOUNCE_MS);
	}

	private applyDecorations() {
		// Clear existing
		this.clearDecorations();

		if (this.gitStatusMap.size === 0) return;

		// Track the most significant status per folder
		const folderStatuses = new Map<string, GitStatus>();

		// Apply file decorations
		for (const [path, status] of this.gitStatusMap) {
			// Obsidian strips .md extension from data-path for markdown files
			const pathWithoutExt = path.replace(/\.md$/, "");

			const cssClass = status === "new" ? "git-new" : "git-modified";

			// Try file elements with and without .md extension
			const el =
				document.querySelector(
					`.nav-file-title[data-path="${path}"]`
				) ||
				document.querySelector(
					`.nav-file-title[data-path="${pathWithoutExt}"]`
				);

			if (el) {
				el.addClass(cssClass);
			}

			// Collect ancestor folders with their status
			const ancestors = getAncestorFolders(path);
			if (pathWithoutExt !== path) {
				for (const f of getAncestorFolders(pathWithoutExt)) {
					if (!ancestors.includes(f)) ancestors.push(f);
				}
			}
			for (const folder of ancestors) {
				const existing = folderStatuses.get(folder);
				if (!existing) {
					folderStatuses.set(folder, status);
				} else if (existing !== status) {
					// Mixed statuses → show as modified
					folderStatuses.set(folder, "modified");
				}
			}
		}

		// Apply folder decorations matching their content status
		for (const [folder, status] of folderStatuses) {
			const el = document.querySelector(
				`.nav-folder-title[data-path="${folder}"]`
			);
			if (el) {
				const cls = status === "new" ? "git-new" : "git-modified";
				el.addClass("git-has-changes");
				el.addClass(cls);
			}
		}
	}

	private clearDecorations() {
		const elements = document.querySelectorAll(GIT_SELECTOR);
		for (const el of Array.from(elements)) {
			for (const cls of GIT_CLASSES) {
				el.removeClass(cls);
			}
		}
	}
}
