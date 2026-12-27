const fs = require('fs');

// fs.globSync is stdlib from Node 22; the workflow pins 24. It replaced the
// glob dependency, which was three calls away from being a build-time dep.
for (const file of fs.globSync('public/*.{js,map,html}')) {
  fs.rmSync(file);
}
