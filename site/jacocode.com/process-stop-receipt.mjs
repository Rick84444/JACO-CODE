// Validate exact identity, not merely a generic DONE status. Exported for
// deterministic regression tests; this does not enable the hidden tool.
export function processStopReceiptMatches(expected,receipt){
 const normalize=name=>typeof name==='string'?name.trim().toLowerCase().replace(/\.exe$/,''):null;
 return Boolean(receipt?.status==='DONE'&&receipt.verified===true&&receipt.result==='terminated'&&
  Number.isSafeInteger(expected?.pid)&&expected.pid>4&&receipt.pid===expected.pid&&
  normalize(expected.expectedName)&&normalize(receipt.name)===normalize(expected.expectedName)&&
  typeof expected.expectedBirth==='string'&&/^\d{12,20}$/.test(expected.expectedBirth)&&receipt.birthId===expected.expectedBirth);
}
