export const entry='receiptTransition';
const base={action:'install',requestId:'fixture-1',versionBefore:'0.25.26'};
const r=state=>({...base,state});
export const cases=[
 {name:'new local admission',run:m=>m.receiptTransition(null,r('INSTALLING'))==='write'},
 {name:'staging after admission',run:m=>m.receiptTransition(r('INSTALLING'),r('RESTARTING'))==='write'},
 {name:'helper claims staged operation',run:m=>m.receiptTransition(r('RESTARTING'),r('ACTIVATING'),true)==='write'},
 {name:'claimed helper final',run:m=>m.receiptTransition(r('ACTIVATING'),r('DONE'),true)==='write'},
 {name:'late old runtime after helper claim',run:m=>m.receiptTransition(r('ACTIVATING'),r('RESTARTING'))==='preserve'},
 {name:'late old runtime after final',run:m=>m.receiptTransition(r('DONE'),r('RESTARTING'))==='preserve'},
 {name:'late old failure cannot overwrite success',run:m=>m.receiptTransition(r('DONE'),r('FAILED'))==='preserve'},
 {name:'helper has no admission',run:m=>m.receiptTransition(null,r('DONE'),true)==='reject'},
 {name:'helper cannot finalize nonclaimed stage',run:m=>m.receiptTransition(r('RESTARTING'),r('DONE'),true)==='reject'},
 {name:'foreign request not allowed',run:m=>m.receiptTransition(r('ACTIVATING'),{...r('DONE'),requestId:'other'},true)==='reject'},
 {name:'wrong prior version not allowed',run:m=>m.receiptTransition(r('ACTIVATING'),{...r('DONE'),versionBefore:'0.24.0'},true)==='reject'},
 {name:'final immutable even helper replay',run:m=>m.receiptTransition(r('FAILED'),r('DONE'),true)==='preserve'},
 {name:'pending states remain fenced',run:m=>['INSTALLING','RESTARTING','ACTIVATING'].every(s=>m.updatePending(r(s)))&&!m.updatePending(r('DONE'))},
 {name:'approved target version cannot be replaced',run:m=>m.receiptTransition({...r('INSTALLING'),expectedVersion:'0.25.27'},{...r('RESTARTING'),expectedVersion:'0.25.28'})==='reject'},
 {name:'checks are not install',run:m=>!m.updatePending({action:'check',state:'INSTALLING'})&&!m.updateTerminal({action:'check',state:'DONE'})},
];
