# Design

The chat is a window of the glass process and uses JACO's existing chat, conversation, steering and stop. It adds no planner, no history and no voice engine.

A person's click and a program's click look the same to a window. Windows can tell them apart while the message is handled (`GetCurrentInputMessageSource`), so the chat drops everything a program sent. Remote control programs that send input as a program are refused too.

When Aura is about to click where the chat is, the chat turns transparent and lets the click through, then comes back. When the person has not typed for eight seconds, the keyboard goes back to the program they came from.

While a mission runs, a message steers that mission and is answered in words only, so it cannot start a second one. The message carries the mission the person saw.

Speech: Windows' own dictation has no Swedish on an ordinary computer, and its voice typing writes wherever the cursor is, which would put the person's words into the document Aura works in. JACO already listens and speaks through the browser. A small JACO window, opened when the person presses the microphone, does that part and passes the words to the glass. It is let in with a one-time key, so a page Aura opens herself cannot speak for the person. The browser's speech recognition can use an external service.

Known limits: the glass opens when Aura uses the computer, not before. A model's answer arrives whole, not word by word. The chat and the keyboard are on the main screen until the person moves the chat.
