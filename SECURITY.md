# Security

Please report a weakness in private: open the repository's **Security** tab and choose **Report a vulnerability**.
Don't open an issue for it. You get an answer there, and credit if you want it.

What matters most here:

- anything that makes the site run script or show content that isn't its own,
- anything that makes it show something wrong about a block, a balance or a payment as if it were checked,
- a request that stops the web server, makes it answer for another visitor, or reaches a file outside the site,
- a secret from a Flux app's specification that shows up anywhere.

The latest version on `main` is the one that gets fixes. For the node that the explorer reads, report to
[fluxd-rattle](https://github.com/Sikbik/fluxd-rattle).
