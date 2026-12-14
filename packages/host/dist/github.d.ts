export type GithubSkill = {
    name: string;
    description: string;
    path: string;
    files: number;
    bytes: number;
    content?: string;
    conflict?: string;
};
export type GithubInstall = {
    url: string;
    commit: string;
    name: string;
    path: string;
};
export declare function createGithub(root: string): {
    preview(url: string, existingNames: Set<string>, parent: AbortSignal): Promise<{
        commit: string;
        skills: GithubSkill[];
    }>;
    install(input: GithubInstall, existingNames: Set<string>, parent: AbortSignal): Promise<{
        name: string;
        path: string;
    }>;
};
