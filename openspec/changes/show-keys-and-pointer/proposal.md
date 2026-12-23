# Show the keys and the pointer while JACO uses the computer

## Current state
Aura's mouse and keyboard input reaches the target window, but a person cannot see which keys were pressed, and the pointer jumps. What a program prints appears first when it has ended.

## Target and acceptance
While Aura uses the computer, a small see-through glass keyboard at the bottom of the screen shows each key as it is pressed, and a glass pointer travels to the place before a click and marks it. What a connected chat's or an approved command prints appears line by line while it runs.

## Falsifier
The change fails if a key lights up that Windows did not accept, if a character from a password field is shown, if the glass receives a click or the keyboard focus, if it appears in the screenshots JACO works from, if keystrokes are written to disk, or if a failure in the glass changes an action or its receipt.
