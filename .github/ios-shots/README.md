Temporary, for one run on a Mac. It comes out before the pull request.

Unit tests first, on the commit as it is. Then `git apply .github/ios-shots/subscriber.patch` and build the app for the simulator once.
Serve with `python3 serve.py 8787`, location 37.7716,-122.4335 granted.

- iPhone 16e: Shots testD1Switch testD2Recents testD3Side testD4Zoomed testD5Near testB3Turn testC1Zoom testA9Idle testA9IdleWide testB1IdleNow, and testE9NoLocation last.
- iPad Pro 13-inch: PadShots testP1Tall testP2Side testP3Turn testP6Before, and Shots testD1Switch testD5Near testA9Idle testA9IdleWide testB1IdleNow.

Short rerun at the final commit, iPhone 16e only: unit tests, then testD5Near testD6Market testD7Parity testE9NoLocation testB3Turn testA1Flow, and the trip pictures of the trip screens thread.
