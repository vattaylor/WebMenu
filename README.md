# Web Menu

Web Menu is a local start page for the sites you use most. Links are grouped, searchable, and checked for availability. You can edit everything from the browser, and the menu is stored in YAML files.

![Web Menu home screen](docs/images/home.png)

## Features

- Grouped links with a title and icon for each group
- Site favicons when they can be fetched, otherwise a local Lucide icon
- Live search across site names, URLs, and group titles
- Date and time with seconds
- Availability checks, with an offline icon when a site cannot be reached
- Colour schemes
- Edit mode for titles, groups, sites, icons, order, and minimised groups
- Click-and-drag reordering in edit mode

The icon library is bundled with the app, so the menu itself does not need internet access to draw icons. Favicon and availability checks do contact the sites you have added.

## Requirements

- Python 3
- PyYAML

On Debian or Ubuntu you can install both with:

```bash
sudo apt update
sudo apt install python3 python3-yaml
```

Or install PyYAML with pip:

```bash
python3 -m pip install -r requirements.txt
```

## Install

1. Copy or clone this project onto the machine that will run the menu.
2. Open a terminal in the project folder.
3. Install PyYAML if it is not already installed.

`server.py` can serve the menu on its own. If this machine already has a web server, keep `server.py` running and point that web server at it. See [Use an existing web server](#use-an-existing-web-server).

## Start the menu

From the project folder:

```bash
python3 server.py
```

You should see:

```text
Web Menu running at http://127.0.0.1:8080
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080) in a browser.

Stop the server with `Ctrl+C`.

The server listens on `127.0.0.1` port `8080` only, so it is available on this computer.

## Unraid

Unraid can pull the published image and run Web Menu as a Docker container.

Image: `ghcr.io/vattaylor/webmenu:latest`

The container listens on port `8080` and stores `config.yaml`, `links.yaml`, and the favicon cache in `/config`.

Publish the image to GitHub Container Registry before the first Unraid pull. From a machine with Docker, in the project folder:

```bash
echo YOUR_GITHUB_TOKEN | docker login ghcr.io -u vattaylor --password-stdin
docker build -t ghcr.io/vattaylor/webmenu:latest .
docker push ghcr.io/vattaylor/webmenu:latest
```

Use a GitHub personal access token with `write:packages` and `read:packages`. After the first push, open the `webmenu` package on GitHub and set its visibility to **Public** so Unraid can pull it without logging in.

A GitHub Actions workflow can publish this image automatically once it is added to the repository.

### Add the container

1. Open the Unraid **Docker** tab and click **Add Container**.
2. Turn on **Advanced View** if you need the registry field.
3. Set **Name** to `WebMenu`.
4. Set **Repository** to `ghcr.io/vattaylor/webmenu:latest`.
5. Set **Registry URL** to `https://ghcr.io`.
6. Add a port mapping:
   - Container port: `8080`
   - Host port: `8080`
   - Type: `TCP`
7. Add a path mapping:
   - Container path: `/config`
   - Host path: `/mnt/user/appdata/webmenu`
   - Access mode: `Read/Write`
8. Optionally add variables `PUID=99` and `PGID=100`. Those match Unraid’s default `nobody` user and `users` group.
9. Click **Apply**. Unraid will pull the image and start the container.
10. Open `http://UNRAID_IP:8080`, replacing `UNRAID_IP` with the address of the Unraid server.

On first start, the container copies the default `config.yaml` and `links.yaml` into `/mnt/user/appdata/webmenu` if those files are not already there. Later edits from the web page are saved in that folder, so they survive container updates.

If host port `8080` is already used on Unraid, choose another host port such as `8088` and open `http://UNRAID_IP:8088`.

### Use the Unraid template

A ready-made template is in [`unraid/webmenu.xml`](unraid/webmenu.xml).

1. Copy `webmenu.xml` to `/boot/config/plugins/dockerMan/templates-user/` on the Unraid server.
2. Open **Docker**, click **Add Container**, and choose **WebMenu** from the template list.
3. Check the port and `/config` path, then click **Apply**.

The template sets the container icon to [`unraid/icon.png`](unraid/icon.png). If the container was added without the template, edit it in Unraid, turn on **Advanced View**, and set **Icon URL** to:

```text
https://raw.githubusercontent.com/vattaylor/WebMenu/main/unraid/icon.png
```

### Update the container

When a new image is published, open the Web Menu container in Unraid and use **Force Update**, or enable auto-update if you use that on the server. The files in `/mnt/user/appdata/webmenu` are kept.

### Run with Docker Compose

```bash
docker compose up -d --build
```

That maps port `8080` and stores config in `./appdata`. To use the published image instead of building locally:

```bash
docker run -d --name webmenu --restart unless-stopped -p 8080:8080 -v /mnt/user/appdata/webmenu:/config ghcr.io/vattaylor/webmenu:latest
```

## Use an existing web server

Web Menu is more than a folder of HTML files. The page loads YAML, favicons, availability, and edit-mode saves through `/api/` on `server.py`. Copying `public/` into nginx, Apache, or another static host is not enough.

Keep `python3 server.py` running, then reverse-proxy your existing web server to `http://127.0.0.1:8080`.

The page requests CSS, JavaScript, icons, and `/api/` from the site root. Give Web Menu its own hostname, such as `menu.example.com`, or proxy the whole site to it. A subdirectory such as `https://example.com/webmenu/` will not work unless those paths are rewritten.

If port `8080` is already taken, change `PORT` near the top of `server.py` and use that port in the proxy.

Edit mode has no login. If the existing site can be reached by other people, restrict access with the web server’s authentication or allow-list.

### nginx

```nginx
server {
    listen 80;
    server_name menu.example.com;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Reload nginx after saving the site config:

```bash
sudo nginx -t
sudo systemctl reload nginx
```

### Apache

Enable the proxy modules, then add a virtual host:

```bash
sudo a2enmod proxy proxy_http
```

```apache
<VirtualHost *:80>
    ServerName menu.example.com

    ProxyPreserveHost On
    ProxyPass / http://127.0.0.1:8080/
    ProxyPassReverse / http://127.0.0.1:8080/
</VirtualHost>
```

Reload Apache:

```bash
sudo systemctl reload apache2
```

### Caddy

```caddy
menu.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Reload Caddy after saving the Caddyfile.

### Keep `server.py` running

A reverse proxy only works while `server.py` is running. On a machine that uses systemd, you can keep it running as a service. Replace the user and path with your own:

```ini
[Unit]
Description=Web Menu
After=network.target

[Service]
Type=simple
User=vaughan
WorkingDirectory=/home/vaughan/Documents/projects/WebMenu
ExecStart=/usr/bin/python3 /home/vaughan/Documents/projects/WebMenu/server.py
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

Save that as `/etc/systemd/system/webmenu.service`, then:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now webmenu
```

The service user must be able to read the project and write `config.yaml`, `links.yaml`, and `.cache/`.

## Use the menu

### Open a site

Click a site name to open it. By default links open in a new tab. You can change that with `open_links_in_new_tab` in `config.yaml`.

Each site shows its favicon when one can be downloaded. If the favicon is missing, the Lucide icon saved for that site is used instead.

### Search

Type in **Search sites and groups**. The list updates as you type and matches site names, URLs, and group titles. Minimised groups open automatically while a search is active.

![Search results for git](docs/images/search.png)

### Groups

Click a group heading to minimise or expand it. The **Minimised** setting in edit mode controls whether a group starts closed the next time you open the menu.

### Clock and colour scheme

The current date and time are shown in the top bar. Use the colour scheme menu to switch between Midnight, Daylight, Forest, Ocean, Ember, and Violet. The chosen scheme is saved in `config.yaml`.

![Daylight colour scheme](docs/images/daylight.png)

### Availability

The server checks each site in the background. If a site cannot be reached, the row is dimmed and a wifi-off icon appears on the right.

The sample **Offline example** group is included so you can see that state. Any HTTP response counts as online, including pages that ask for a login.

## Edit the menu

Click **Edit** to change the menu from the browser. Click **Done** when you have finished.

![Edit mode](docs/images/edit.png)

In edit mode you can:

- Change the page title and subtitle
- Rename a group, or change its icon
- Tick **Minimised** so a group starts closed
- Add or delete groups and sites
- Change a site name, URL, or icon
- Reorder groups and sites with the up and down arrows
- Drag the grip handle on the left of a group or site and drop it on the new position

Site URLs must start with `http://` or `https://`. Changes are saved to `links.yaml` as you edit.

### Choose an icon

Click a group or site icon to open the icon picker. Filter by name, then click an icon to use it.

![Icon picker](docs/images/icon-picker.png)

If a site favicon is available, the menu still prefers the favicon. The Lucide icon is the fallback.

## Configuration files

The server reloads these files on each request, so a restart is not required after a manual edit.

### `links.yaml`

Site title, subtitle, groups, and links live here.

```yaml
site:
  title: Web Menu
  subtitle: Quick links to your sites
groups:
  - id: search
    title: Search
    icon: search
    collapsed: false
    links:
      - name: Google
        url: https://www.google.com
        icon: search
```

| Field | Meaning |
| --- | --- |
| `site.title` | Name shown in the header |
| `site.subtitle` | Short line under the title |
| `groups[].id` | Stable group id |
| `groups[].title` | Group name |
| `groups[].icon` | Lucide icon name, such as `search` or `folder` |
| `groups[].collapsed` | `true` to start the group minimised |
| `groups[].links[].name` | Site name |
| `groups[].links[].url` | Full `http://` or `https://` address |
| `groups[].links[].icon` | Fallback Lucide icon if no favicon is found |

Icon names match the files in `public/icons/lucide/`, without the `.svg` suffix.

### `config.yaml`

Appearance and runtime settings live here.

```yaml
settings:
  color_scheme: midnight
  check_interval_seconds: 45
  availability_timeout_seconds: 5
  open_links_in_new_tab: true
```

| Setting | Meaning |
| --- | --- |
| `color_scheme` | One of `midnight`, `daylight`, `forest`, `ocean`, `ember`, `violet` |
| `check_interval_seconds` | How often sites are checked |
| `availability_timeout_seconds` | How long to wait for each site |
| `open_links_in_new_tab` | `true` to open sites in a new tab |

`color_schemes` in the same file defines the colours for each scheme. You can adjust those values if you want a custom look.

## Project layout

```text
WebMenu/
  server.py          Local server
  config.yaml        Settings and colour schemes
  links.yaml         Title, groups, and sites
  public/            Page, styles, scripts, and icons
  docs/images/       Screenshots used in this README
  Dockerfile         Container image
  docker-compose.yml Optional local Docker run
  unraid/webmenu.xml Unraid container template
  unraid/icon.png    Unraid container icon
```

Favicons are cached in `.cache/favicons/` when running `server.py` directly, or in `/config/.cache/favicons/` in Docker. That folder is created automatically and can be deleted if you want the icons fetched again.
