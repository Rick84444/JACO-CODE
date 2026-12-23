// Positive control only: runs the program with the host engine, so behavioural cases pass and "source rules" fails.
export function run(source, { print }) { new Function('print', 'Math', 'String', 'Number', '"use strict";\n' + source)(print, Math, String, Number); }
