//! Skills: folders that each hold a `SKILL.md`, instructions for an agent that the user runs with
//! a slash command and the model reads when a task calls for them.

mod frontmatter;

use std::collections::BTreeMap;
use std::fmt::Write;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use ur_protocol::SkillInfo;

/// Where a skill's instructions take the arguments of its command.
const ARGUMENTS: &str = "$ARGUMENTS";

/// The skills installed in two directories. Each use reads them again, so an edit needs no
/// restart.
#[derive(Clone, Debug)]
pub struct Skills {
    /// The most specific first: of skills with the same name, the first directory's wins.
    directories: [PathBuf; 2],
}

/// An installed skill.
struct Skill {
    name: String,
    description: String,
    hint: String,
    /// Its `SKILL.md`.
    path: PathBuf,
    /// Whether the user can run it.
    user: bool,
    /// Whether the model learns of it.
    model: bool,
    instructions: String,
}

impl Skills {
    /// The skills for work in `project`: its own, in `.ur/skills`, and the user's, in `personal`.
    #[must_use]
    pub fn new(project: &Path, personal: &Path) -> Self {
        Self {
            directories: [project.join(".ur/skills"), personal.into()],
        }
    }

    /// The skills the user can run, by name.
    ///
    /// # Errors
    /// If a skill can't be read.
    pub fn list(&self) -> Result<Vec<SkillInfo>> {
        let skills = self.read()?.into_iter().filter(|skill| skill.user);
        let infos = skills.map(|skill| SkillInfo {
            name: skill.name,
            description: skill.description,
            hint: skill.hint,
        });
        Ok(infos.collect())
    }

    /// What an agent gets in place of the user's `text`, if that runs a skill: `/`, its name and
    /// any arguments. A first word with another `/` is a path, so no command.
    ///
    /// # Errors
    /// If there is no such skill for the user, or a skill can't be read.
    pub fn run(&self, text: &str) -> Result<Option<String>> {
        let Some(command) = text.strip_prefix('/') else {
            return Ok(None);
        };
        let (name, arguments) = command
            .split_once(char::is_whitespace)
            .unwrap_or((command, ""));
        if name.is_empty() || name.contains('/') {
            return Ok(None);
        }
        let mut skills = self.read()?.into_iter();
        let skill = skills
            .find(|skill| skill.user && skill.name == name)
            .with_context(|| {
                format!("there is no skill /{name}. To send this as text, begin it with a space")
            })?;
        Ok(Some(skill.with(arguments.trim())))
    }

    /// What the model must know to use the skills it can choose, if there are any.
    ///
    /// # Errors
    /// If a skill can't be read.
    pub fn prompt(&self) -> Result<Option<String>> {
        let mut list = String::new();
        for skill in self.read()?.iter().filter(|skill| skill.model) {
            let Skill {
                name, description, ..
            } = skill;
            write!(list, "\n- {name}: {description} ({})", skill.path.display())?;
        }
        Ok((!list.is_empty()).then(|| {
            format!(
                "These skills are installed. When a task matches the description of one, read \
                 its file and follow it. Paths in it are relative to its directory.\n{list}"
            )
        }))
    }

    /// Whether `path`, with its symlinks resolved, is in the user's own directory of skills or a
    /// folder linked from it.
    #[must_use]
    pub fn personal(&self, path: &Path) -> bool {
        let [_, personal] = &self.directories;
        let within = |directory: &Path| {
            let directory = directory.canonicalize();
            directory.is_ok_and(|directory| path.starts_with(directory))
        };
        let entries = fs::read_dir(personal).into_iter().flatten().flatten();
        within(personal)
            || entries
                .map(|entry| entry.path())
                .any(|entry| within(&entry))
    }

    fn read(&self) -> Result<Vec<Skill>> {
        let mut skills = BTreeMap::new();
        for directory in &self.directories {
            for skill in read(directory)? {
                skills.entry(skill.name.clone()).or_insert(skill);
            }
        }
        Ok(skills.into_values().collect())
    }
}

/// The skills in the folders of `directory`, which need not exist.
fn read(directory: &Path) -> Result<Vec<Skill>> {
    let failed = || format!("reading {}", directory.display());
    let entries = match fs::read_dir(directory) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        entries => entries.with_context(failed)?,
    };
    let mut skills = Vec::new();
    for entry in entries {
        let entry = entry.with_context(failed)?;
        let path = entry.path().join("SKILL.md");
        let text = match fs::read_to_string(&path) {
            // Other files and folders can be beside the skills.
            Err(error)
                if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) =>
            {
                continue;
            }
            text => text.with_context(|| format!("reading {}", path.display()))?,
        };
        skills.extend(Skill::parse(
            &entry.file_name().to_string_lossy(),
            path,
            &text,
        ));
    }
    // Directories list their entries in any order.
    skills.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(skills)
}

impl Skill {
    /// The skill in `folder` whose `SKILL.md`, at `path`, holds `text`. It takes the folder's name
    /// if its own can't be typed as a command, and there is none if neither can.
    fn parse(folder: &str, path: PathBuf, text: &str) -> Option<Self> {
        let (mut fields, instructions) = frontmatter::parse(text);
        let mut field = |key| fields.remove(key).unwrap_or_default();
        let name = [field("name"), folder.into()].into_iter().find(|name| {
            !name.is_empty() && !name.contains(|c: char| c == '/' || c.is_whitespace())
        })?;
        let is = |value: &str| ["true", "yes", "on", "1"].contains(&&*value.to_lowercase());
        let user = field("user-invocable");
        Some(Self {
            name,
            description: field("description"),
            hint: field("argument-hint"),
            path,
            user: user.is_empty() || is(&user),
            model: !is(&field("disable-model-invocation")),
            instructions: instructions.trim().into(),
        })
    }

    /// The skill's instructions with the `arguments` of its command, at their end if it has no
    /// other place for them.
    fn with(&self, arguments: &str) -> String {
        let mut instructions = self.instructions.replace(ARGUMENTS, arguments);
        if !arguments.is_empty() && !self.instructions.contains(ARGUMENTS) {
            instructions += "\n\n";
            instructions += arguments;
        }
        format!(
            "Follow the skill {}, from {}. Paths in it are relative to its directory.\n\n{instructions}",
            self.name,
            self.path.display()
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A project and the user's directory of skills, both empty.
    fn installed() -> (tempfile::TempDir, Skills) {
        let root = tempfile::tempdir().unwrap();
        let skills = Skills::new(&root.path().join("project"), &root.path().join("personal"));
        (root, skills)
    }

    fn install(directory: &Path, folder: &str, text: &str) {
        let folder = directory.join(folder);
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("SKILL.md"), text).unwrap();
    }

    fn names(skills: &Skills) -> Vec<String> {
        let skills = skills.list().unwrap().into_iter();
        skills.map(|skill| skill.name).collect()
    }

    #[test]
    fn a_projects_skill_replaces_the_users_of_the_same_name() {
        let (_root, skills) = installed();
        assert_eq!(skills.list().unwrap(), []);
        assert_eq!(skills.prompt().unwrap(), None);
        let [project, personal] = &skills.directories;
        install(
            personal,
            "a",
            "---\nname: ship\ndescription: Mine\n---\nMy way",
        );
        install(personal, "review", "Look closely");
        install(
            project,
            "ship",
            "---\ndescription: Ours\nargument-hint: '[version]'\n---\nOur way",
        );
        // Neither is a skill.
        fs::write(personal.join(".DS_Store"), "").unwrap();
        fs::create_dir(personal.join("notes")).unwrap();
        let skill = |name: &str, description: &str, hint: &str| SkillInfo {
            name: name.into(),
            description: description.into(),
            hint: hint.into(),
        };
        assert_eq!(
            skills.list().unwrap(),
            [skill("review", "", ""), skill("ship", "Ours", "[version]")]
        );
        let ran = skills.run("/ship").unwrap().unwrap();
        assert!(ran.ends_with("\n\nOur way"), "{ran}");
    }

    #[test]
    fn a_name_that_cant_be_typed_gives_way_to_the_folders() {
        let (_root, skills) = installed();
        let [_, personal] = &skills.directories;
        install(personal, "release", "---\nname: Release notes\n---\n");
        install(personal, "tidy", "---\nname: web/tidy\n---\n");
        install(personal, "not typed", "");
        assert_eq!(names(&skills), ["release", "tidy"]);
    }

    #[test]
    fn a_command_becomes_the_skills_instructions_with_its_arguments() {
        let (_root, skills) = installed();
        let [_, personal] = &skills.directories;
        install(personal, "fix", "Fix $ARGUMENTS. Test $ARGUMENTS.\n");
        install(personal, "plan", "---\nname: plan\n---\n\nMake a plan.\n");
        let run = |text| skills.run(text).unwrap();
        let file = |name: &str| personal.join(name).join("SKILL.md").display().to_string();
        let follow = |name, rest| {
            let file = file(name);
            Some(format!(
                "Follow the skill {name}, from {file}. Paths in it are relative to its \
                 directory.\n\n{rest}"
            ))
        };
        assert_eq!(
            run("/fix the menu\nand it"),
            follow("fix", "Fix the menu\nand it. Test the menu\nand it.")
        );
        assert_eq!(run("/fix"), follow("fix", "Fix . Test ."));
        assert_eq!(run("/plan "), follow("plan", "Make a plan."));
        assert_eq!(
            run("/plan\nthe move"),
            follow("plan", "Make a plan.\n\nthe move")
        );
        for text in [
            "fix",
            "",
            "/",
            "/ fix",
            " /fix",
            "/Users/me/fix it",
            "a /fix",
        ] {
            assert_eq!(run(text), None, "{text}");
        }
        for unknown in ["/fixes", "/Fix", "/clear now"] {
            let error = skills.run(unknown).unwrap_err().to_string();
            assert!(error.contains("there is no skill /"), "{error}");
        }
    }

    #[test]
    fn a_skill_is_shown_to_those_it_is_for() {
        let (_root, skills) = installed();
        let [project, personal] = &skills.directories;
        install(personal, "both", "---\ndescription: Everyone's\n---\n");
        install(
            personal,
            "model",
            "---\ndescription: The model's\nuser-invocable: false\n---\n",
        );
        install(
            project,
            "user",
            "---\ndescription: The user's\ndisable-model-invocation: True\n---\n",
        );
        assert_eq!(names(&skills), ["both", "user"]);
        skills.run("/model").unwrap_err();
        let prompt = skills.prompt().unwrap().unwrap();
        let file = |name: &str| personal.join(name).join("SKILL.md").display().to_string();
        let list = format!(
            "\n\n- both: Everyone's ({})\n- model: The model's ({})",
            file("both"),
            file("model")
        );
        assert!(prompt.ends_with(&list), "{prompt}");
    }

    #[test]
    fn a_skill_that_cant_be_read_is_named() {
        let (_root, skills) = installed();
        let [_, personal] = &skills.directories;
        install(personal, "broken", "");
        fs::write(personal.join("broken/SKILL.md"), [0xff]).unwrap();
        let error = skills.list().unwrap_err().to_string();
        assert!(error.ends_with("broken/SKILL.md"), "{error}");
    }
}
