// Основное приложение
class LoveDiveApp {
    constructor() {
        this.currentProfileIndex = 0;
        this.profiles = [];
        this.matches = [];
        this.likes = 0;
        this.views = 0;
        this.currentPage = 'profiles';
        this.searchSettings = {
            gender: 'female',
            minAge: 18,
            maxAge: 35,
            distance: 50
        };
        this.userCityId = null;
        
        this.init();
    }

    async init() {
        // Инициализация VK API
        const apiInitialized = await vkApi.init();
        
        if (!apiInitialized) {
            alert('Ошибка инициализации VK API. Пожалуйста, откройте приложение через ВКонтакте.');
            return;
        }
        
        // Загрузка настроек поиска
        this.searchSettings = vkApi.loadSearchSettings();
        
        // Получение информации о текущем пользователе
        const userInfo = await vkApi.getUserInfo();
        if (userInfo) {
            this.userCityId = userInfo.city?.id || null;
            
            // Автозаполнение формы профиля
            document.getElementById('name').value = `${userInfo.first_name} ${userInfo.last_name}`;
            document.getElementById('age').value = this.calculateAge(userInfo.bdate) || '';
            document.getElementById('city').value = userInfo.city?.title || '';
            document.getElementById('bio').value = userInfo.about || '';
            document.getElementById('interests').value = userInfo.interests || '';
        }
        
        // Установка обработчиков событий
        this.setupEventListeners();
        
        // Загрузка профилей
        await this.loadProfiles();
        
        // Отображение первого профиля
        if (this.profiles.length > 0) {
            this.displayProfile(this.currentProfileIndex);
        } else {
            document.getElementById('current-profile').innerHTML = 
                '<p style="text-align:center;padding:40px;">Нет доступных анкет. Попробуйте изменить настройки поиска.</p>';
        }
        
        console.log('LoveDive App initialized');
    }

    setupEventListeners() {
        // Навигация
        document.querySelectorAll('.nav-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const page = e.target.dataset.page;
                this.switchPage(page);
            });
        });

        // Кнопки действий
        document.getElementById('like-btn').addEventListener('click', () => this.handleLike());
        document.getElementById('dislike-btn').addEventListener('click', () => this.handleDislike());
        document.getElementById('star-btn').addEventListener('click', () => this.handleStar());

        // Форма профиля
        document.getElementById('profile-form').addEventListener('submit', (e) => {
            e.preventDefault();
            this.saveProfile();
        });

        // Настройки
        document.getElementById('settings-btn').addEventListener('click', () => {
            this.openModal('settings-modal');
            this.loadSettingsForm();
        });

        document.getElementById('close-modal').addEventListener('click', () => {
            this.closeAllModals();
        });

        document.getElementById('apply-settings').addEventListener('click', () => {
            this.applySettings();
        });

        // Ползунок расстояния
        document.getElementById('distance').addEventListener('input', (e) => {
            document.getElementById('distance-value').textContent = e.target.value;
        });

        // Модальное окно мэтча
        document.getElementById('write-message').addEventListener('click', () => {
            this.writeMessage();
        });

        document.getElementById('share-match').addEventListener('click', () => {
            this.shareMatch();
        });

        document.getElementById('continue-swiping').addEventListener('click', () => {
            this.closeAllModals();
        });
    }

    switchPage(page) {
        // Скрыть все страницы
        document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
        document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));

        // Показать выбранную страницу
        document.getElementById(`${page}-page`).classList.add('active');
        document.querySelector(`[data-page="${page}"]`).classList.add('active');

        this.currentPage = page;

        // Обновить контент страницы
        if (page === 'matches') {
            this.renderMatches();
        } else if (page === 'profile') {
            this.loadProfileForm();
        }
    }

    async loadProfiles() {
        try {
            console.log('Загрузка профилей...');
            
            // Определяем пол для поиска
            let sexParam = 0; // 0 - все, 1 - женский, 2 - мужской
            if (this.searchSettings.gender === 'female') {
                sexParam = 1;
            } else if (this.searchSettings.gender === 'male') {
                sexParam = 2;
            }

            // Получаем список пользователей через VK API
            const response = await vkApi.vk.call('users.search', {
                count: 30,
                fields: 'photo_200,city,bdate,about,interests,online,sex',
                sex: sexParam,
                age_from: this.searchSettings.minAge,
                age_to: this.searchSettings.maxAge,
                has_photo: 1, // Только пользователи с фотографией
                online: 0 // 0 - все, 1 - только онлайн
            });
            
            if (response && response.items) {
                this.profiles = response.items.map(user => ({
                    id: user.id,
                    name: `${user.first_name} ${user.last_name}`,
                    age: this.calculateAge(user.bdate),
                    city: user.city?.title || 'Город не указан',
                    bio: user.about || 'Информация отсутствует',
                    interests: user.interests || 'Интересы не указаны',
                    photo: user.photo_200 || 'https://via.placeholder.com/400x400/cccccc/666666?text=No+Photo',
                    online: user.online === 1
                }));
                
                // Фильтруем пользователей без возраста или слишком молодых
                this.profiles = this.profiles.filter(p => p.age && p.age >= 18);
                
                console.log(`✅ Загружено ${this.profiles.length} профилей`);
            } else {
                console.warn('Пустой ответ от API');
                this.profiles = [];
            }
            
        } catch (error) {
            console.error('❌ Ошибка загрузки профилей:', error);
            
            // Fallback на тестовые данные при ошибке
            this.profiles = this.getTestProfiles();
            console.log('Используются тестовые данные');
        }
    }

    getTestProfiles() {
        return [
            {
                id: 1,
                name: 'Анна Иванова',
                age: 24,
                city: 'Москва',
                bio: 'Люблю путешествовать и фотографировать. Ищу интересных людей для общения!',
                interests: 'путешествия, фотография, музыка, йога',
                photo: 'https://via.placeholder.com/400x400/e74c3c/ffffff?text=Anna',
                online: true
            },
            {
                id: 2,
                name: 'Максим Петров',
                age: 27,
                city: 'Санкт-Петербург',
                bio: 'Программист, люблю спорт и активный отдых.',
                interests: 'программирование, бег, велосипед, кино',
                photo: 'https://via.placeholder.com/400x400/3498db/ffffff?text=Maxim',
                online: false
            },
            {
                id: 3,
                name: 'Елена Сидорова',
                age: 22,
                city: 'Казань',
                bio: 'Студентка, обожаю читать книги и готовить.',
                interests: 'литература, кулинария, искусство, театр',
                photo: 'https://via.placeholder.com/400x400/2ecc71/ffffff?text=Elena',
                online: true
            }
        ];
    }

    calculateAge(birthday) {
        if (!birthday) return null;
        
        try {
            const birthDate = new Date(birthday);
            const today = new Date();
            
            if (isNaN(birthDate.getTime())) return null;
            
            let age = today.getFullYear() - birthDate.getFullYear();
            const monthDiff = today.getMonth() - birthDate.getMonth();
            
            if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getDate())) {
                age--;
            }
            
            return age;
        } catch (e) {
            console.error('Error calculating age:', e);
            return null;
        }
    }

    displayProfile(index) {
        if (index >= this.profiles.length) {
            alert('Больше нет анкет! Возвращаемся к началу.');
            this.currentProfileIndex = 0;
            index = 0;
        }

        const profile = this.profiles[index];
        
        document.getElementById('profile-name').textContent = profile.name;
        document.getElementById('profile-age').textContent = profile.age + ' лет';
        document.getElementById('profile-city').textContent = profile.city;
        document.getElementById('profile-bio').textContent = profile.bio;
        document.getElementById('profile-interests').textContent = profile.interests;
        document.getElementById('profile-photo').src = profile.photo;
        
        const onlineBadge = document.getElementById('online-status');
        onlineBadge.style.display = profile.online ? 'block' : 'none';

        this.views++;
        this.updateStats();
    }

    async handleLike() {
        const currentProfile = this.profiles[this.currentProfileIndex];
        
        if (!currentProfile) return;
        
        this.likes++;
        
        // Отправляем лайк через VK API
        try {
            await vkApi.sendLike(currentProfile.id);
            console.log(`Лайк отправлен пользователю ${currentProfile.name}`);
        } catch (error) {
            console.error('Ошибка отправки лайка:', error);
        }
        
        // Симуляция мэтча (в реальном приложении здесь будет проверка взаимного лайка)
        // Для демо используем вероятность 30%
        if (Math.random() < 0.3) {
            this.matches.push(currentProfile);
            this.saveMatches();
            this.showMatchModal(currentProfile);
        }

        this.nextProfile();
        this.updateStats();
    }

    handleDislike() {
        this.nextProfile();
    }

    async handleStar() {
        // Суперлайк - приоритетный показ
        const currentProfile = this.profiles[this.currentProfileIndex];
        
        if (!currentProfile) return;
        
        console.log('⭐ Суперлайк для:', currentProfile.name);
        
        // В реальном приложении здесь можно отправить специальное уведомление
        try {
            await vkApi.sendLike(currentProfile.id);
        } catch (error) {
            console.error('Ошибка суперлайка:', error);
        }
        
        this.nextProfile();
    }

    nextProfile() {
        this.currentProfileIndex++;
        
        if (this.currentProfileIndex >= this.profiles.length) {
            // Загружаем новую порцию профилей
            this.loadMoreProfiles();
        } else {
            this.displayProfile(this.currentProfileIndex);
        }
    }

    async loadMoreProfiles() {
        console.log('Загрузка дополнительных профилей...');
        await this.loadProfiles();
        this.currentProfileIndex = 0;
        
        if (this.profiles.length > 0) {
            this.displayProfile(0);
        } else {
            document.getElementById('current-profile').innerHTML = 
                '<p style="text-align:center;padding:40px;">Больше нет анкет. Попробуйте изменить настройки поиска.</p>';
        }
    }

    showMatchModal(profile) {
        this.openModal('match-modal');
        this.currentMatch = profile;
    }

    async writeMessage() {
        if (this.currentMatch) {
            const message = prompt(`Написать сообщение для ${this.currentMatch.name}:`);
            
            if (message && message.trim()) {
                try {
                    await vkApi.sendMessage(this.currentMatch.id, message);
                    alert('Сообщение отправлено! ✅');
                    this.closeAllModals();
                } catch (error) {
                    alert('Ошибка отправки сообщения. Возможно, у вас нет прав на отправку сообщений этому пользователю.');
                    console.error('Error sending message:', error);
                }
            }
        }
    }

    async shareMatch() {
        if (this.currentMatch) {
            const text = `Я нашел пару в LoveDive! Познакомьтесь с ${this.currentMatch.name} 💘 #LoveDive`;
            
            try {
                await vkApi.postToWall(text);
                alert('Опубликовано на стене! 🎉');
            } catch (error) {
                alert('Ошибка публикации. Проверьте права доступа.');
                console.error('Error posting to wall:', error);
            }
        }
    }

    saveProfile() {
        const profileData = {
            name: document.getElementById('name').value,
            age: parseInt(document.getElementById('age').value),
            city: document.getElementById('city').value,
            bio: document.getElementById('bio').value,
            interests: document.getElementById('interests').value
        };

        // Сохраняем локально
        vkApi.saveUserData(profileData);
        
        // В реальном приложении здесь можно обновить профиль пользователя через API
        console.log('Профиль сохранен:', profileData);
        
        alert('Анкета сохранена! ✅');
    }

    loadProfileForm() {
        const savedData = vkApi.loadUserData();
        if (savedData) {
            document.getElementById('name').value = savedData.name || '';
            document.getElementById('age').value = savedData.age || '';
            document.getElementById('city').value = savedData.city || '';
            document.getElementById('bio').value = savedData.bio || '';
            document.getElementById('interests').value = savedData.interests || '';
        }
    }

    loadSettingsForm() {
        const settings = this.searchSettings;
        
        // Устанавливаем значения радио-кнопок
        const genderRadio = document.querySelector(`input[name="gender"][value="${settings.gender}"]`);
        if (genderRadio) {
            genderRadio.checked = true;
        }
        
        document.getElementById('min-age').value = settings.minAge;
        document.getElementById('max-age').value = settings.maxAge;
        document.getElementById('distance').value = settings.distance;
        document.getElementById('distance-value').textContent = settings.distance;
    }

    applySettings() {
        this.searchSettings = {
            gender: document.querySelector('input[name="gender"]:checked').value,
            minAge: parseInt(document.getElementById('min-age').value),
            maxAge: parseInt(document.getElementById('max-age').value),
            distance: parseInt(document.getElementById('distance').value)
        };

        // Сохраняем настройки
        vkApi.saveSearchSettings(this.searchSettings);
        
        this.closeAllModals();
        
        // Перезагружаем профили с новыми настройками
        this.currentProfileIndex = 0;
        this.loadProfiles().then(() => {
            if (this.profiles.length > 0) {
                this.displayProfile(0);
            }
            alert('Настройки применены! Загружены новые анкеты. ✅');
        });
    }

    renderMatches() {
        const matchesList = document.getElementById('matches-list');
        
        if (this.matches.length === 0) {
            matchesList.innerHTML = '<p class="empty-message">У вас пока нет мэтчей. Лайкайте анкеты, чтобы найти пару! 💘</p>';
            return;
        }

        matchesList.innerHTML = this.matches.map(match => `
            <div class="match-card" onclick="app.openMatchChat(${match.id})">
                <img src="${match.photo}" alt="${match.name}">
                <h4>${match.name}</h4>
                <p>${match.age} лет, ${match.city}</p>
            </div>
        `).join('');
    }

    openMatchChat(userId) {
        // Открываем диалог с пользователем
        const message = prompt('Написать сообщение:');
        if (message) {
            vkApi.sendMessage(userId, message);
        }
    }

    updateStats() {
        document.querySelector('.stats').innerHTML = `
            <span>📤 ${this.likes} Лайков</span>
            <span>❤️ ${this.matches.length} Мэтчей</span>
            <span>👀 ${this.views} Просмотров</span>
        `;
    }

    openModal(modalId) {
        document.getElementById(modalId).classList.add('show');
    }

    closeAllModals() {
        document.querySelectorAll('.modal').forEach(modal => {
            modal.classList.remove('show');
        });
    }

    loadSavedData() {
        const savedMatches = localStorage.getItem('lovedive_matches');
        if (savedMatches) {
            this.matches = JSON.parse(savedMatches);
        }
        
        const savedLikes = localStorage.getItem('lovedive_likes');
        if (savedLikes) {
            this.likes = parseInt(savedLikes);
        }
        
        const savedViews = localStorage.getItem('lovedive_views');
        if (savedViews) {
            this.views = parseInt(savedViews);
        }
        
        this.updateStats();
    }

    saveMatches() {
        localStorage.setItem('lovedive_matches', JSON.stringify(this.matches));
        localStorage.setItem('lovedive_likes', this.likes.toString());
        localStorage.setItem('lovedive_views', this.views.toString());
    }
}

// Запуск приложения
document.addEventListener('DOMContentLoaded', () => {
    window.app = new LoveDiveApp();
});