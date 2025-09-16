declare module "http-proxy" {
    function createProxyServer(options?: Options): httpProxy;
}

interface httpProxy extends proxyModules {
    on(event: "error" | "proxyReq" | "proxyReqWs" | "proxyRes" | "open" | "close", listener: (...args: any[]) => void): this;
}

interface proxyModules {
    web: typeof WebProxyModule;
    ws: typeof WsProxyModule;
    listen: typeof ListenModule;
    close: typeof CloseModule;
}

declare function WebProxyModule(req: any, res: any, options: Options): void;
declare function WsProxyModule(req: any, socket: any, head: any, options: Options): void;
declare function ListenModule(port: number): void;
declare function CloseModule(): void;

/**
 * Options for configuring the HTTP proxy server.
 * 
 * NOTE: `options.ws` and `options.ssl` are optional.
 *    `options.target and `options.forward` cannot be
 *    both missing
 *
 */
interface Options {
    target?: string; // <url string to be parsed with the url module >
    forward?: string; // <url string to be parsed with the url module >
    agent?: any; // <object to be passed to http(s).request >
    ssl?: any; // <object to be passed to https.createServer() >
    ws?: boolean; // <true/false, if you want to proxy websockets>
    xfwd?: boolean; // <true/false, adds x-forward headers>
    secure?: boolean; // <true/false, verify SSL certificate>
    toProxy?: boolean; // <true/false, explicitly specify if we are proxying to another proxy>
    prependPath?: boolean; // <true/false, Default: true - specify whether you want to prepend the target's path to the proxy path>
    ignorePath?: boolean; // <true/false, Default: false - specify whether you want to ignore the proxy path of the incoming request>
    localAddress?: string; // <Local interface string to bind for outgoing connections >
    changeOrigin?: boolean; // <true/false, Default: false - changes the origin of the host header to the target URL>
    preserveHeaderKeyCase?: boolean; // <true/false, Default: false - specify whether you want to keep letter case of response header key >
    auth?: string; // <Basic authentication i.e. 'user:password' to compute an Authorization header.
    hostRewrite?: string | null; // <rewrites the location hostname on(201 / 301 / 302 / 307 / 308) redirects, Default: null.
    autoRewrite?: boolean; // <rewrites the location host / port on(201 / 301 / 302 / 307 / 308) redirects based on requested host / port.Default: false.
    protocolRewrite?: string | null; // <rewrites the location protocol on(201 / 301 / 302 / 307 / 308) redirects to 'http' or 'https'.Default: null.
}