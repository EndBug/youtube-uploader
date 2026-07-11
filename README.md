# YouTube Uploader

A simple script to bulk-upload videos from a folder to YouTube and create a playlist named after that folder.

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Get your YouTube Data API credentials and save them as `credentials.json` in the project root.  
   See: [Creating a client secret for the YouTube Data API](https://github.com/beveradb/youtube-bulk-upload/blob/a6d457c828f196d7af8b76239fc0d9cbb7215495/README.md#creating-a-client-secret-for-the-youtube-data-api)

3. Run the script:

   ```bash
   npm start
   ```

   On first run, you'll be prompted to authorize with Google. A `token.json` file is saved so you don't have to do this again.

## Usage

When prompted, enter the path to a folder containing video files (`.mp4`, `.mkv`, `.avi`, `.mov`, `.webm`, etc.).

The script uploads each video as unlisted, creates a playlist from the folder name, and prints the playlist URL when done.
