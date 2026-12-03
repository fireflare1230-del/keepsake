# Keepsake: one page for SHINE judges

**Live demo:** https://fireflare1230-del.github.io/keepsake/ → tap "Tour the sample family".
No sign-up. The sample person, Walt, is fictional.

## The problem

7.4 million Americans 65+ live with Alzheimer's, cared for by nearly 13 million
unpaid family caregivers (Alzheimer's Association, 2026 Facts and Figures).
Families want to keep talking with the person they love, but ordinary
conversation keeps turning into a memory test, and memory tests hurt.

## What Keepsake is

A short daily visit a caregiver does *sitting beside* their loved one. Lane,
an openly AI companion, asks about their life (their hometown, their work,
their music) instead of testing what they remember. The caregiver sets up a
profile once and sees a gentle summary after each visit.

Keepsake is a general wellness and family connection tool, not a medical
device. It helps; it does not heal. So far only I have tested it, with
made-up test profiles. No family or patient has used it yet.

## Why it is different (the constraint, not the novelty)

There are other AI companions for dementia, and a crowded field of quiz games
and caregiver organizers. Keepsake is the one built around what it refuses
to do:

1. **It cannot quiz or correct.** Every reply passes an output check in code
   before the person sees it. Questions with right answers are not allowed.
2. **It watches for distress first.** Before the AI is even asked, a word check
   looks for signs of fear, pain, or emergency. If it finds one, Lane stops
   talking and a large "Get [caregiver]" button with a call link takes over
   the screen. A help button is always on screen too.
3. **It asks before it remembers.** When the person mentions something new,
   Lane suggests it to the caregiver instead of saving it.
4. **Their story stays on their device.** No server holds anyone's history.
5. **It is a ritual, not a hotline.** A calm visit, done together, every day.

## Designed using published research

Reminiscence therapy, errorless learning, and spaced retrieval (practice one
helpful fact with no wrong answers). Dementia-friendly design: one thing per
screen, large text and buttons, no timeouts, no swipes.

## How it makes money (not yet charging anyone)

Free version always. Families: $4.99/month for extras like a lost-phone backup
and sharing with siblings. Memory care programs: a per-site license. No ads,
ever: an app used by a confused person must not sell them anything.

## What is built

React + TypeScript web app that works on a tablet. 860+ automated tests, a
safety-checked conversation engine that runs every AI visit, a hand-written
scripted visit that works with no AI key, and a caregiver dashboard with visit
summaries and a printable report. An encrypted storage layer is built and
tested; moving the screens onto it is the next step.

## What is next

Talk with 10 family caregivers and 3 memory care staff, then build the top
features they ask for. Finish moving the caregiver area onto the encrypted
storage. Offline mode for spotty internet.
