// Copies the CodeMirror 5 files the webview uses from node_modules into
// media/vendor/codemirror. Run `npm run vendor:codemirror` after upgrading the
// "codemirror" dev dependency; the copied files are committed so the packaged
// extension does not need node_modules at runtime.
const fs = require('fs');
const path = require('path');

const source = path.join(__dirname, '..', 'node_modules', 'codemirror');
const target = path.join(__dirname, '..', 'media', 'vendor', 'codemirror');

const files = [
  'lib/codemirror.js',
  'lib/codemirror.css',
  'mode/javascript/javascript.js',
  'addon/fold/foldcode.js',
  'addon/fold/foldgutter.js',
  'addon/fold/foldgutter.css',
  'addon/fold/brace-fold.js',
  'addon/edit/matchbrackets.js',
  'addon/edit/closebrackets.js',
  'addon/comment/comment.js',
  'addon/hint/show-hint.js',
  'addon/hint/show-hint.css',
  'addon/display/placeholder.js',
  'addon/selection/active-line.js',
  'addon/search/searchcursor.js',
  'keymap/sublime.js',
  'LICENSE'
];

fs.mkdirSync(target, { recursive: true });
for (const file of files) {
  fs.copyFileSync(path.join(source, file), path.join(target, path.basename(file)));
  console.log(`copied ${file}`);
}

const { version } = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
console.log(`CodeMirror ${version} vendored into media/vendor/codemirror`);
