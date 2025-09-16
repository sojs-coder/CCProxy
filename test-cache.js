#!/usr/bin/env node

const http = require('http');

async function testCache() {
    console.log('Testing cache system...\n');

    const testRequests = [
        'http://localhost:8080/',
        'http://localhost:8080/test.html',
        'http://localhost:8080/api/test',
    ];

    for (const url of testRequests) {
        console.log(`Testing: ${url}`);
        try {
            const startTime = Date.now();
            await makeRequest(url);
            const duration = Date.now() - startTime;
            console.log(`✓ First request took ${duration}ms (should cache now)\n`);

            // Test cache hit
            const startTime2 = Date.now();
            await makeRequest(url);
            const duration2 = Date.now() - startTime2;
            console.log(`✓ Second request took ${duration2}ms (should be from cache)\n`);
        } catch (error) {
            console.error(`✗ Error testing ${url}:`, error.message, '\n');
        }
    }
}

function makeRequest(url) {
    return new Promise((resolve, reject) => {
        const req = http.get(url, (res) => {
            let data = '';
            res.on('data', (chunk) => data += chunk);
            res.on('end', () => {
                console.log(`  Status: ${res.statusCode}`);
                console.log(`  Content-Type: ${res.headers['content-type']}`);
                console.log(`  Content length: ${data.length} bytes`);
                resolve(data);
            });
        });

        req.on('error', reject);
        req.setTimeout(10000, () => {
            req.destroy();
            reject(new Error('Request timeout'));
        });
    });
}

testCache().catch(console.error);