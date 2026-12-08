// Работа с VK API
class VKApi {
    constructor() {
        this.vk = window.vkBridge;
        this.userId = null;
        this.accessToken = null;
    }

    // Инициализация
    async init() {
        try {
            // Проверяем, доступен ли VK Bridge
            if (!this.vk) {
                console.error('VK Bridge not found');
                return false;
            }
            
            await this.vk.init();
            
            // Получаем информацию о пользователе
            const userInfo = await this.getUserInfo();
            
            if (userInfo && userInfo.id) {
                this.userId = userInfo.id;
                console.log('✅ VK API initialized, user ID:', this.userId);
                return true;
            } else {
                console.error('Не удалось получить информацию о пользователе');
                return false;
            }
        } catch (error) {
            console.error('❌ VK API initialization error:', error);
            return false;
        }
    }

    // Получение информации о пользователе
    async getUserInfo() {
        try {
            const response = await this.vk.call('users.get', {
                fields: 'photo_200,city,about,bdate,interests,sex'
            });
            
            if (response && response.length > 0) {
                return response[0];
            }
            return null;
        } catch (error) {
            console.error('Error getting user info:', error);
            return null;
        }
    }

    // Отправка лайка
    async sendLike(userId) {
        try {
            await this.vk.call('likes.add', {
                type: 'profile',
                item_id: userId
            });
            console.log('Лайк отправлен пользователю', userId);
            return true;
        } catch (error) {
            console.error('Error sending like:', error);
            return false;
        }
    }

    // Отправка сообщения
    async sendMessage(userId, message) {
        try {
            await this.vk.call('messages.send', {
                user_id: userId,
                message: message,
                random_id: Date.now()
            });
            console.log('Сообщение отправлено пользователю', userId);
            return true;
        } catch (error) {
            console.error('Error sending message:', error);
            throw error;
        }
    }

    // Публикация на стене
    async postToWall(text, attachment) {
        try {
            await this.vk.call('wall.post', {
                message: text,
                attachments: attachment || ''
            });
            console.log('Публикация на стене успешна');
            return true;
        } catch (error) {
            console.error('Error posting to wall:', error);
            throw error;
        }
    }

    // Получение списка пользователей
    async getUsersList(count = 20) {
        try {
            const response = await this.vk.call('users.search', {
                count: count,
                fields: 'photo_200,city,about,bdate,interests,online,sex'
            });
            return response.items || [];
        } catch (error) {
            console.error('Error getting users list:', error);
            return [];
        }
    }

    // Сохранение данных в localStorage
    saveUserData(data) {
        try {
            localStorage.setItem('lovedive_user_data', JSON.stringify(data));
        } catch (e) {
            console.error('Error saving user data:', e);
        }
    }

    // Загрузка данных из localStorage
    loadUserData() {
        try {
            const data = localStorage.getItem('lovedive_user_data');
            return data ? JSON.parse(data) : null;
        } catch (e) {
            console.error('Error loading user data:', e);
            return null;
        }
    }

    // Сохранение настроек поиска
    saveSearchSettings(settings) {
        try {
            localStorage.setItem('lovedive_search_settings', JSON.stringify(settings));
        } catch (e) {
            console.error('Error saving search settings:', e);
        }
    }

    // Загрузка настроек поиска
    loadSearchSettings() {
        try {
            const settings = localStorage.getItem('lovedive_search_settings');
            return settings ? JSON.parse(settings) : {
                gender: 'female',
                minAge: 18,
                maxAge: 35,
                distance: 50
            };
        } catch (e) {
            console.error('Error loading search settings:', e);
            return {
                gender: 'female',
                minAge: 18,
                maxAge: 35,
                distance: 50
            };
        }
    }
}

const vkApi = new VKApi();