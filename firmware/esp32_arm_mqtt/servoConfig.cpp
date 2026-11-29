#include "config.h"
#include "servoConfig.h"
#include <Arduino.h>

#if defined(ARDUINO_ARCH_ESP32)
int ESP32ServoDriver::_nextChannel = 0;

ESP32ServoDriver::ESP32ServoDriver()
  : _pin {-1},
    _channel {-1},
    _minUs {MIN_PULSE_WIDTH},
    _maxUs {MAX_PULSE_WIDTH},
    _currentUs {1500}
{
}

uint32_t ESP32ServoDriver::usToDuty(int us) const
{
  // 50 Hz period = 20,000 microseconds.
  // 14-bit resolution = 16,383 max count.
  return (static_cast<uint32_t>(us) * PWM_MAX) / 20000UL;
}

void ESP32ServoDriver::attach(int pin, int min_us, int max_us)
{
  _pin = pin;
  _minUs = min_us;
  _maxUs = max_us;

#if defined(ESP_ARDUINO_VERSION_MAJOR) && (ESP_ARDUINO_VERSION >= ESP_ARDUINO_VERSION_VAL(3, 0, 0))
  // Arduino-ESP32 Core 3.x / 4.x API
  ledcAttach(_pin, PWM_FREQ, PWM_RES);
  ledcWrite(_pin, usToDuty(_currentUs));
#else
  // Arduino-ESP32 Core 2.x API
  if (_channel < 0)
  {
    _channel = _nextChannel++;
  }
  ledcSetup(_channel, PWM_FREQ, PWM_RES);
  ledcAttachPin(_pin, _channel);
  ledcWrite(_channel, usToDuty(_currentUs));
#endif
}

void ESP32ServoDriver::write(int angle)
{
  angle = constrain(angle, 0, 180);
  _currentUs = _minUs + ((_maxUs - _minUs) * angle) / 180;
  if (_pin >= 0)
  {
    writeMicroseconds(_currentUs);
  }
}

void ESP32ServoDriver::writeMicroseconds(int us)
{
  _currentUs = constrain(us, _minUs, _maxUs);
  if (_pin >= 0)
  {
    uint32_t duty = usToDuty(_currentUs);
#if defined(ESP_ARDUINO_VERSION_MAJOR) && (ESP_ARDUINO_VERSION >= ESP_ARDUINO_VERSION_VAL(3, 0, 0))
    ledcWrite(_pin, duty);
#else
    if (_channel >= 0)
    {
      ledcWrite(_channel, duty);
    }
#endif
  }
}

int ESP32ServoDriver::read() const
{
  if (_maxUs == _minUs) return 0;
  return ((_currentUs - _minUs) * 180) / (_maxUs - _minUs);
}

bool ESP32ServoDriver::attached() const
{
  return _pin >= 0;
}

void ESP32ServoDriver::detach()
{
  if (_pin < 0) return;
#if defined(ESP_ARDUINO_VERSION_MAJOR) && (ESP_ARDUINO_VERSION >= ESP_ARDUINO_VERSION_VAL(3, 0, 0))
  ledcDetach(_pin);
#else
  if (_channel >= 0)
  {
    ledcDetachPin(_pin);
  }
#endif
  _pin = -1;
}
#endif

ServoConfig::ServoConfig(int _pin, ServoRot _rot, int _minAngle, int _maxAngle)
  : pin {_pin},
    rot {_rot},
    min_angle {_minAngle},
    max_angle {_maxAngle}
{
}

void ServoConfig::begin(int angle)
{
  // Terapkan batas aman & ServoRot::Reverse SEBELUM pin mulai mengirim pulsa PWM
  write(angle);
  servoObj.attach(pin);
}

void ServoConfig::write(int angle)
{
  int safe_angle {constrain(angle, min_angle, max_angle)};
  switch (rot)
  {
  case ServoRot::Normal:
    servoObj.write(constrain(safe_angle, 0, 180));
    return;
  case ServoRot::Reverse:
    servoObj.write(constrain(180 - safe_angle, 0, 180));
    return;
  }
}

int ServoConfig::getMinAngle() const
{
  return min_angle;
}

int ServoConfig::getMaxAngle() const
{
  return max_angle;
}

int ServoConfig::getPin() const
{
  return pin;
}