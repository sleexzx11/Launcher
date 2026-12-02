const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const distroDir = path.join(root, 'rede-eclypse-distro');
const distroModsDir = path.join(distroDir, 'instance', 'mods');
const pcLauncherDistroDir = path.resolve(root, '..', 'rede-eclypse-launcher', 'distribution');
const cfInstanceMods = 'C:/Users/gusta/curseforge/minecraft/Instances/Dragon mine z server/mods';

const LARGE_MOD_THRESHOLD_BYTES = 95 * 1024 * 1024;
const REPO_OWNER = 'sleexzx11';
const REPO_NAME = 'Launcher';
const RELEASE_TAG = 'mods-large';

function getGitHubToken() {
    const out = execSync('git credential fill', {
        input: 'protocol=https\nhost=github.com\n\n',
        encoding: 'utf8'
    });
    const match = out.match(/^password=(.+)$/m);
    if (!match || !match[1]) {
        throw new Error('Nao foi possivel obter o token do GitHub via git credential fill.');
    }
    return match[1].trim();
}

function ensureLargeModsGitignore(largeModFiles) {
    const gitignorePath = path.join(root, '.gitignore');
    const beginMarker = '# BEGIN LARGE PC MODS (GitHub Releases)';
    const endMarker = '# END LARGE PC MODS (GitHub Releases)';

    let content = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
    const blockRegex = new RegExp(`\\r?\\n?${beginMarker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${endMarker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\r?\\n?`, 'g');
    content = content.replace(blockRegex, '').replace(/\s+$/, '');

    if (largeModFiles.length > 0) {
        const entries = largeModFiles.map(f => `rede-eclypse-distro/instance/mods/${f}`);
        const block = `${beginMarker}\n${entries.join('\n')}\n${endMarker}\n`;
        content = content ? `${content}\n\n${block}` : block;
    } else if (content) {
        content += '\n';
    }

    fs.writeFileSync(gitignorePath, content, 'utf8');

    for (const file of largeModFiles) {
        const relPath = `rede-eclypse-distro/instance/mods/${file}`;
        execSync(`git rm --cached --ignore-unmatch "${relPath}"`, { cwd: root, stdio: 'pipe' });
    }
}

async function githubRequest(url, token, options = {}) {
    const headers = Object.assign({
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/vnd.github+json',
        'User-Agent': 'rede-eclypse-sync',
        'X-GitHub-Api-Version': '2022-11-28'
    }, options.headers || {});

    return fetch(url, Object.assign({}, options, { headers }));
}

async function getOrCreateLargeModsRelease(token) {
    const tagUrl = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/tags/${RELEASE_TAG}`;
    let res = await githubRequest(tagUrl, token);

    if (res.status === 404) {
        console.log(`-> Criando GitHub Release "${RELEASE_TAG}" em ${REPO_OWNER}/${REPO_NAME}...`);
        const createUrl = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases`;
        res = await githubRequest(createUrl, token, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                tag_name: RELEASE_TAG,
                target_commitish: 'main',
                name: 'Mods Grandes (PC)',
                body: 'Arquivos de mods maiores que 95 MB hospedados automaticamente via GitHub Releases.',
                draft: false,
                prerelease: false
            })
        });
    }

    if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Falha ao obter/criar Release (${res.status}): ${errText}`);
    }

    return res.json();
}

async function uploadLargeModsToRelease(largeModFiles) {
    if (largeModFiles.length === 0) return;

    const token = getGitHubToken();
    const release = await getOrCreateLargeModsRelease(token);
    const existingAssets = Array.isArray(release.assets) ? release.assets : [];

    for (const modFile of largeModFiles) {
        const fullPath = path.join(distroModsDir, modFile);
        const stat = fs.statSync(fullPath);
        const existing = existingAssets.find(a => a.name === modFile);

        if (existing && existing.size === stat.size) {
            console.log(`  [OK] ${modFile} ja esta atualizado na Release (${(stat.size / 1024 / 1024).toFixed(2)} MB).`);
            continue;
        }

        if (existing) {
            console.log(`  -> Removendo versao antiga de ${modFile} na Release...`);
            const delUrl = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/assets/${existing.id}`;
            const delRes = await githubRequest(delUrl, token, { method: 'DELETE' });
            if (!delRes.ok) {
                throw new Error(`Falha ao deletar asset antigo ${modFile}: ${delRes.status}`);
            }
        }

        console.log(`  -> Enviando ${modFile} (${(stat.size / 1024 / 1024).toFixed(2)} MB) para GitHub Releases...`);
        const buffer = fs.readFileSync(fullPath);
        const uploadUrl = `https://uploads.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/${release.id}/assets?name=${encodeURIComponent(modFile)}`;
        const upRes = await githubRequest(uploadUrl, token, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/java-archive',
                'Content-Length': String(stat.size)
            },
            body: buffer
        });

        if (!upRes.ok) {
            const errText = await upRes.text();
            throw new Error(`Falha no upload de ${modFile} (${upRes.status}): ${errText}`);
        }
        console.log(`  [OK] ${modFile} publicado na Release!`);
    }
}

async function main() {
    console.log('========================================================');
    console.log('      Rede Eclypse — Atualizador do Modpack');
    console.log('========================================================\n');

    // 1. Sincronizar mods do CurseForge se solicitado
    if (process.argv.includes('--curseforge') && fs.existsSync(cfInstanceMods)) {
        console.log('-> Sincronizando mods da pasta do CurseForge...');
        const cfFiles = fs.readdirSync(cfInstanceMods).filter(f => f.endsWith('.jar'));
        for (const f of cfFiles) {
            const cleanName = f.replace(/%2b/gi, '+');
            const src = path.join(cfInstanceMods, f);
            const dst = path.join(distroModsDir, cleanName);
            fs.copyFileSync(src, dst);
        }
    }

    // 2. Gerar manifesto distribution.json atualizado
    console.log('-> Gerando novo distribution.json com hashes atualizados...');
    execSync(`node "${path.join(distroDir, 'generate-distribution.js')}"`, { stdio: 'inherit' });

    // 3. Identificar mods maiores que 95 MB e atualizar .gitignore
    const modFiles = fs.readdirSync(distroModsDir).filter(f => f.endsWith('.jar')).sort();
    const largeModFiles = modFiles.filter(f => fs.statSync(path.join(distroModsDir, f)).size > LARGE_MOD_THRESHOLD_BYTES);
    ensureLargeModsGitignore(largeModFiles);

    // 4. Atualizar a pasta local do launcher PC se existir (fallback offline)
    if (fs.existsSync(pcLauncherDistroDir)) {
        console.log('-> Sincronizando arquivos de fallback local do launcher PC...');
        fs.mkdirSync(pcLauncherDistroDir, { recursive: true });
        fs.copyFileSync(
            path.join(distroDir, 'distribution.json'),
            path.join(pcLauncherDistroDir, 'distribution.json')
        );

        const launcherModsDir = path.join(pcLauncherDistroDir, 'instance', 'mods');
        fs.mkdirSync(launcherModsDir, { recursive: true });
        for (const m of modFiles) {
            fs.copyFileSync(path.join(distroModsDir, m), path.join(launcherModsDir, m));
        }
    }

    // 5. Subir mods grandes para GitHub Releases e arquivos restantes para o Git
    if (!process.argv.includes('--no-push')) {
        if (largeModFiles.length > 0) {
            console.log('\n-> Publicando mods > 95 MB no GitHub Releases...');
            await uploadLargeModsToRelease(largeModFiles);
        }

        console.log('\n-> Enviando atualizacao para o GitHub (sleexzx11/Launcher)...');
        execSync('git add .', { cwd: root, stdio: 'inherit' });
        const status = execSync('git status --porcelain', { cwd: root }).toString().trim();
        if (status) {
            const commitMsg = process.argv[2] && !process.argv[2].startsWith('--')
                ? process.argv[2]
                : 'Atualizacao do Modpack';
            execSync(`git commit -m "${commitMsg}"`, { cwd: root, stdio: 'inherit' });
            execSync('git push origin main', { cwd: root, stdio: 'inherit' });
            console.log('\n========================================================');
            console.log(' ✔ SUCESSO: O modpack foi atualizado no GitHub!');
            console.log(' Os jogadores receberao os novos mods ao abrir o launcher.');
            console.log('========================================================\n');
        } else {
            console.log('\n[INFO] Nenhuma alteracao pendente no Git.');
        }
    } else {
        console.log('\n[OK] distribution.json atualizado localmente (modo sem push).');
    }
}

main().catch(err => {
    console.error('Erro ao atualizar modpack:', err.message);
    process.exit(1);
});
