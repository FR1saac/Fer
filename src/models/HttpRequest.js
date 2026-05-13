class HttpRequest {
    constructor(id, label, method, url, headers = {}, body) {
        this.id = id;
        this.label = label;
        this.method = method;
        this.url = url;
        this.headers = headers;
        this.body = body;
    }
}

module.exports = {
    HttpRequest
};