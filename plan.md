# Proxy Cache System Plan

## 1. Project Setup
- Install dependencies:
  - `sqlite3` for database operations
  - `fs-extra` for file system operations
  - (Optional) `node-fetch` or `axios` for HTTP requests if not using the proxy for fetching
- Create a `db.sqlite` file for tracking cache metadata
- Create a `files/` directory for storing cached files

## 2. Database Schema
- Table: `cache`
  - `path` (TEXT, PRIMARY KEY): Relative file path (e.g., `some/file`)
  - `last_updated` (INTEGER): Unix timestamp of last cache update

## 3. Request Handling Flow
1. On each HTTP request to the proxy server:
   - Parse the request URL to determine the local file path (e.g., `/some/file` → `files/some/file`)
2. Check if the file exists in the local cache directory:
   - If the file exists:
     - Query the `cache` table for the file's `last_updated` timestamp
     - If the file is less than 1 week old (604800 seconds):
       - Serve the file directly from disk
     - If the file is older than 1 week:
       - Fetch the file from the remote server (using proxy or HTTP request)
       - Overwrite the local file
       - Update the `last_updated` timestamp in the DB
       - Serve the new file
   - If the file does not exist:
     - Fetch the file from the remote server
     - Save it to the local cache directory
     - Insert a new row in the `cache` table with the current timestamp
     - Serve the file

## 4. Fetching and Caching
- Use the proxy or an HTTP client to fetch the file from the remote server
- Ensure the directory structure exists before saving files
- Handle errors (e.g., file not found on remote, network issues)

## 5. Serving Files
- Use `fs.createReadStream` to pipe the file to the response
- Set appropriate headers (e.g., `Content-Type`)

## 6. Updating the Database
- On cache update or insert, use `INSERT OR REPLACE` to update the `cache` table
- Use transactions for batch operations if needed

## 7. Additional Considerations
- Handle concurrent requests for the same file gracefully
- Optionally, add logging for cache hits, misses, and refreshes
- Optionally, add a cleanup script to remove old/unused files

## 8. Example Directory Structure
```
CCProxy/
├── files/
│   └── ... (cached files)
├── db.sqlite
├── index.ts
├── plan.md
└── ...
```

## 9. Next Steps
- Implement the logic in `index.ts` following this plan
- Test with various file requests to ensure correct caching behavior
