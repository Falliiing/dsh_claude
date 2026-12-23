type Position = {
    line: number;
    character: number;
};
type Range = {
    start: Position;
    end: Position;
};
export interface Query {
    root: string;
    file: string;
    text: string;
    method: 'textDocument/definition' | 'textDocument/diagnostic';
    position?: Position;
}
export interface Analysis {
    definitions: {
        path: string;
        range: Range;
    }[];
    diagnostics: {
        range: Range;
        severity: number;
        source: 'ts';
        code: number;
        message: string;
    }[];
    truncated: boolean;
}
type Id = number | string;
declare const capabilities: {
    readonly positionEncoding: "utf-16";
    readonly textDocumentSync: {
        readonly openClose: true;
        readonly change: 1;
    };
    readonly definitionProvider: true;
    readonly diagnosticProvider: {
        readonly interFileDependencies: true;
        readonly workspaceDiagnostics: false;
    };
};
type Result = {
    capabilities: typeof capabilities;
} | {
    uri: string;
    range: Range;
}[] | {
    kind: 'full';
    items: Analysis['diagnostics'];
};
export type RpcReply = {
    jsonrpc: '2.0';
} & ({
    id: Id;
    result: Result;
} | {
    id: Id;
    error: {
        code: number;
        message: string;
    };
} | {
    method: '$/claudeTruncated';
    params: {
        id: Id;
    };
});
export {};
