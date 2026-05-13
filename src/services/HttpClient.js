const https = require('https');
const http = require('http');

class HttpClient {
    static async sendRequest(method, url, headers, body) {
        return new Promise((resolve, reject) => {
            try {
                const parsedUrl = new URL(url);
                const options = {
                    hostname: parsedUrl.hostname,
                    port: parsedUrl.port || (parsedUrl.protocol === 'https:' ? 443 : 80),
                    path: `${parsedUrl.pathname}${parsedUrl.search}`,
                    method: method.toUpperCase(),
                    headers: headers || {}
                };

                const req = (parsedUrl.protocol === 'https:' ? https : http).request(options, (res) => {
                    let data = '';
                    res.on('data', (chunk) => {
                        data += chunk.toString();
                    });
                    res.on('end', () => {
                        resolve({
                            statusCode: res.statusCode,
                            headers: res.headers,
                            body: data
                        });
                    });
                });

                req.on('error', (err) => {
                    reject(err);
                });

                if (body) {
                    req.write(body);
                }
                req.end();
            } catch (error) {
                reject(error);
            }
        });
    }
}

module.exports = {
    HttpClient
};